import axios from 'axios';
import { env } from '../config/env';
import { PHOTO_START_YEAR } from '../config/constants';
import { type AssetResponseDto, AssetTypeEnum, AssetVisibility } from '../../types';

export const immichApi = axios.create({
  baseURL: env.immich.apiUrl,
  headers: {
    Accept: 'application/json',
    'x-api-key': env.immich.apiKey,
  },
});

const BATCH_SIZE = 50;

/**
 * Search API v2 filter tree (server v3.2.0+). Every condition here is load-bearing:
 *
 * - visibility: v3 changed the default from `timeline` to *any* visibility, so
 *   without this archived photos come back.
 * - trashedAt: the old flat fields excluded trashed assets implicitly; the filter
 *   tree does not, so without this deleted photos come back.
 *
 * The filter tree and the deprecated flat fields (takenAfter, type, ...) are
 * mutually exclusive — mixing them is a 400.
 */
export const buildSearchFilter = (takenAt: { gte: string; lte?: string }) => ({
  visibility: { eq: AssetVisibility.Timeline },
  type: { eq: AssetTypeEnum.Image },
  trashedAt: { eq: null },
  takenAt,
});

export const validateToken = () => immichApi.post('/auth/validateToken');

export const fetchRandomImages = async (): Promise<AssetResponseDto[]> => {
  try {
    const res = await immichApi.post<AssetResponseDto[]>('/search/random', {
      size: BATCH_SIZE,
      filter: buildSearchFilter({ gte: `${PHOTO_START_YEAR}-01-01T00:00:00.000Z` }),
    });
    return res.data;
  } catch (error) {
    console.error('Error fetching random images:', error);
    return [];
  }
};

export const fetchMemoryImages = async (takenAfter: string, takenBefore: string): Promise<AssetResponseDto[]> => {
  try {
    const res = await immichApi.post<AssetResponseDto[]>('/search/random', {
      size: BATCH_SIZE,
      // lte (not lt) preserves the inclusive upper bound the old takenBefore had.
      filter: buildSearchFilter({ gte: takenAfter, lte: takenBefore }),
    });
    return res.data;
  } catch (error) {
    console.error(`Error fetching memory images (${takenAfter} - ${takenBefore}):`, error);
    return [];
  }
};

export const getAssetBuffer = async (id: string): Promise<Buffer> => {
  const res = await immichApi.get(`/assets/${id}/thumbnail?size=preview`, {
    responseType: 'arraybuffer',
  });

  return Buffer.from(res.data);
};

export const fetchAssetInfo = async (id: string): Promise<AssetResponseDto> => {
  const res = await immichApi.get<AssetResponseDto>(`/assets/${id}`);
  return res.data;
};

export const archiveAsset = async (id: string): Promise<AssetResponseDto> => {
  const { ownerId } = await fetchAssetInfo(id);

  const apiKey = env.immich.ownersApiKeys[ownerId];

  if (!apiKey) {
    throw new Error(`No API key found for owner ${ownerId}`);
  }

  const res = await immichApi.put<AssetResponseDto>(
    `/assets/${id}`,
    { visibility: AssetVisibility.Archive },
    {
      headers: {
        'x-api-key': apiKey,
      },
    },
  );
  return res.data;
};
