import axios from 'axios';
import { env } from '../config/env';
import { recordWeatherSample } from '../stats/recorder';
import type { CurrentWeather } from '../../types';

const API_KEY = env.weather.apiKey;
const LAT = env.weather.lat;
const LON = env.weather.lon;
// Weather is only usable once we have an API key and coordinates to look up.
const hasConfig = Boolean(API_KEY) && LAT !== undefined && LON !== undefined;
// Keep the de-dup cache aligned with how often we refresh so a background poll
// always finds the cache just expired and triggers a fresh fetch + sample.
const WEATHER_TTL_MS = env.client.weatherRefreshInterval;

// IQAir AirVisual API v2 response (https://api-docs.iqair.com). We only pull the
// current conditions from the nearest monitoring city to the configured coords.
type IqAirResponse = {
  status: string;
  data: {
    current: {
      pollution: {
        aqius: number; // US AQI
      };
      weather: {
        tp: number; // temperature, °C
        pr: number; // pressure, hPa/mb
        hu: number; // humidity, %
        ws: number; // wind speed, m/s
        wd: number; // wind direction, degrees
        ic: string; // icon code, e.g. "04d"
      };
    };
  };
};

function getWeatherIconUrl(icon: string) {
  return `https://www.iqair.com/dl/assets/svg/weather/ic-weather-${icon}.svg`;
}

async function fetchWeather(): Promise<CurrentWeather> {
  const res = await axios.get<IqAirResponse>('https://api.airvisual.com/v2/nearest_city', {
    params: { lat: LAT, lon: LON, key: API_KEY },
  });

  const { pollution, weather } = res.data.data.current;

  return {
    aqi: pollution.aqius,
    humidity: weather.hu,
    icon: weather.ic,
    iconUrl: getWeatherIconUrl(weather.ic),
    pressure: weather.pr,
    temperature: weather.tp,
    wind: {
      // IQAir reports wind in m/s; the UI displays km/h.
      speed: Math.round(weather.ws * 3.6),
      direction: weather.wd,
    },
  };
}

let cached: { value: CurrentWeather; expires: number } | null = null;
let inFlight: Promise<CurrentWeather> | null = null;

// The frontend polls /api/weather per device; each request used to hit IQAir
// AND record a stats sample. Cache the upstream response for ~60s (de-duping
// concurrent and rapid polls) and record exactly one sample per real fetch.
export const getCurrentWeather = async (): Promise<CurrentWeather | null> => {
  if (!hasConfig) return null;

  const now = Date.now();
  if (cached && cached.expires > now) return cached.value;
  if (inFlight) return inFlight;

  inFlight = fetchWeather()
    .then((value) => {
      cached = { value, expires: Date.now() + WEATHER_TTL_MS };
      recordWeatherSample({
        temperature: value.temperature,
        aqi: value.aqi,
        humidity: value.humidity,
        icon: value.icon,
        windSpeed: value.wind.speed,
      });
      return value;
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
};

// Weather/AQI samples used to be recorded only as a side effect of the
// frontend slideshow polling /api/weather. The slideshow only runs while the
// cast app is alive (START_HOUR–END_HOUR), so nothing was tracked outside that
// window. Poll from the server on a timer instead, so weather and air quality
// are sampled around the clock regardless of cast hours.
export const startWeatherPolling = (): void => {
  if (!hasConfig || !env.client.weatherEnabled) return;

  const tick = () => {
    void getCurrentWeather().catch((err) => {
      console.error('[weather] background poll failed:', err instanceof Error ? err.message : err);
    });
  };

  tick();
  setInterval(tick, env.client.weatherRefreshInterval);
};
