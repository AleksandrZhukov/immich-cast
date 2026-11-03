import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { immichApi } from './immich';
import { DATA_DIR } from '../stats/recorder';

const CACHE_DIR = path.join(DATA_DIR, 'live');
const UUID_RE = /^[0-9a-f-]{36}$/i;

const inFlight = new Map<string, Promise<string>>();

// Immich serves iPhone live clips as untranscoded HEVC, which the Nest Hub can't
// decode, and browsers can't play video backwards (negative playbackRate is
// unsupported in Chrome). So we bake one H.264 "boomerang" (forward + reversed)
// per clip with ffmpeg and cache it on disk.
//
// The Nest Hub decoder is the constraint: iPhone clips arrive at 24–120 fps
// with Display P3 tags, which play on desktop but go black or freeze on the
// Hub. So every clip is normalized to 30 fps CFR, Main profile, bt709, 600p
// (the Hub screen height), and the LIVE_LOOPS repeats are baked in so the
// device plays one file straight through instead of restarting it.
const LIVE_LOOPS = 3;
const loopLabels = Array.from({ length: LIVE_LOOPS }, (_, i) => `[l${i}]`).join('');

export function getLiveBoomerang(videoId: string): Promise<string> {
  if (!UUID_RE.test(videoId)) return Promise.reject(new Error(`Invalid video id ${videoId}`));

  let job = inFlight.get(videoId);
  if (!job) {
    job = buildBoomerang(videoId).finally(() => inFlight.delete(videoId));
    inFlight.set(videoId, job);
  }
  return job;
}

async function buildBoomerang(videoId: string): Promise<string> {
  const out = path.join(CACHE_DIR, `${videoId}.mp4`);
  if (await stat(out).catch(() => null)) return out;

  await mkdir(CACHE_DIR, { recursive: true });
  const src = path.join(CACHE_DIR, `${videoId}.src`);
  const tmp = path.join(CACHE_DIR, `${videoId}.tmp.mp4`);

  try {
    const res = await immichApi.get(`/assets/${videoId}/video/playback`, { responseType: 'arraybuffer' });
    await writeFile(src, Buffer.from(res.data));

    const proc = Bun.spawn(
      [
        'ffmpeg',
        '-y',
        '-loglevel',
        'error',
        '-i',
        src,
        '-filter_complex',
        `[0:v]fps=30,scale=-2:600,format=yuv420p,split[f][r];[r]reverse[rv];[f][rv]concat=n=2:v=1:a=0,` +
          `split=${LIVE_LOOPS}${loopLabels};${loopLabels}concat=n=${LIVE_LOOPS}:v=1:a=0[out]`,
        '-map',
        '[out]',
        '-an',
        '-c:v',
        'libx264',
        '-profile:v',
        'main',
        '-level',
        '3.1',
        '-preset',
        'veryfast',
        '-crf',
        '23',
        '-color_primaries',
        'bt709',
        '-color_trc',
        'bt709',
        '-colorspace',
        'bt709',
        '-movflags',
        '+faststart',
        tmp,
      ],
      { stderr: 'pipe' },
    );
    if ((await proc.exited) !== 0) {
      throw new Error(`ffmpeg failed for ${videoId}: ${await new Response(proc.stderr).text()}`);
    }
    await rename(tmp, out);
    return out;
  } finally {
    await rm(src, { force: true });
    await rm(tmp, { force: true });
  }
}
