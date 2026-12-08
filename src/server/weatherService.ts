import fs from 'node:fs';
import path from 'node:path';
import type { HourlyWeatherSnapshot, UkSector } from '../shared/ukAirspace.ts';

export interface RegionalHistoricalHour {
  regionKey: string;
  dateIso: string;
  month: number;
  hourUtc: number;
  dayOfWeek: number; // 0 = Sun, 6 = Sat
  tempC: number;
  dewPointC: number;
  cloudBaseFt: number;
  lowCloudPct: number;
  totalCloudPct: number;
  visibilityKm: number;
  windKt: number;
  gustKt: number;
  precipMm: number;
  isDay: boolean;
}

interface RegionalAnchor {
  regionKey: string;
  lat: number;
  lng: number;
}

const REGIONAL_ANCHORS: RegionalAnchor[] = [
  { regionKey: 'South East & London', lat: 51.45, lng: -0.45 },
  { regionKey: 'South & South West', lat: 50.95, lng: -2.65 },
  { regionKey: 'Midlands & East', lat: 52.45, lng: -1.10 },
  { regionKey: 'North & Wales', lat: 53.75, lng: -2.15 },
  { regionKey: 'Scotland', lat: 56.35, lng: -3.85 },
  { regionKey: 'Northern Ireland', lat: 54.55, lng: -6.45 },
];

const ARCHIVE_CACHE_PATH = '/tmp/uk_aerodensity_5yr_weather_v1.json';

interface CachedArchivePayload {
  cachedAtMs: number;
  startDate: string;
  endDate: string;
  source: 'open-meteo-live' | 'calibrated-fallback';
  records: RegionalHistoricalHour[];
}

interface CachedForecastPayload {
  targetDateIso: string;
  cachedAtMs: number;
  source: 'open-meteo-live' | 'calibrated-fallback';
  bySector: Record<string, HourlyWeatherSnapshot[]>;
}

let inMemoryArchiveCache: CachedArchivePayload | null = null;
let inMemoryForecastCache: CachedForecastPayload | null = null;

function formatYmd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function getTargetTomorrowUtc(): { dateIso: string; dayName: string; isWeekend: boolean } {
  const now = new Date();
  const tomorrow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const dateIso = formatYmd(tomorrow);
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const dow = tomorrow.getUTCDay();
  return {
    dateIso,
    dayName: dayNames[dow],
    isWeekend: dow === 0 || dow === 6,
  };
}

function computeCloudBaseFt(tempC: number, dewPointC: number, lowCloudPct: number): number {
  const spread = Math.max(0.3, tempC - dewPointC);
  const rawLcl = spread * 400; // Aviation rule of thumb: ~400 ft per 1°C spread
  if (lowCloudPct < 20) {
    return Math.min(9500, Math.max(3800, Math.round(rawLcl * 1.9)));
  }
  if (lowCloudPct < 52) {
    // Scattered low cloud (FEW/SCT): no low BKN/OVC ceiling blocking VFR
    return Math.min(8500, Math.max(2400, Math.round(rawLcl * 1.8)));
  }
  return Math.min(8500, Math.max(300, Math.round(rawLcl)));
}

function estimateVisibilityKmFromMet(
  tempC: number,
  dewPointC: number,
  precipMm: number,
  lowCloudPct: number,
  windKt: number
): number {
  const spread = Math.max(0, tempC - dewPointC);
  let vis = 28;
  if (spread < 2.2) vis -= (2.2 - spread) * 7.5;
  if (precipMm > 0) vis -= Math.min(14, precipMm * 4.5);
  if (lowCloudPct > 80) vis -= (lowCloudPct - 80) * 0.25;
  if (windKt < 4 && spread < 3.0) vis -= 4.5; // radiation mist/fog risk
  return Number(Math.max(0.8, Math.min(35, vis)).toFixed(1));
}

function seededNoise(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function generateFallback5YrArchive(startDate: string, endDate: string): RegionalHistoricalHour[] {
  const records: RegionalHistoricalHour[] = [];
  const start = new Date(`${startDate}T00:00:00Z`).getTime();
  const end = new Date(`${endDate}T00:00:00Z`).getTime();
  const dayMs = 86_400_000;
  const synopticHours = [6, 10, 14, 18];

  for (let rIdx = 0; rIdx < REGIONAL_ANCHORS.length; rIdx++) {
    const anchor = REGIONAL_ANCHORS[rIdx];
    const northFactor = (anchor.lat - 50.5) / 7.0; // 0 in south, ~0.85 in Scotland

    for (let t = start; t <= end; t += dayMs) {
      const dt = new Date(t);
      const dateIso = formatYmd(dt);
      const month = dt.getUTCMonth() + 1;
      const dayOfWeek = dt.getUTCDay();
      const dayIndex = Math.floor(t / dayMs);
      const seasonAngle = ((month - 1) / 12) * 2 * Math.PI;
      const summerBias = -Math.cos(seasonAngle); // -1 winter, +1 summer

      const synopticWave = Math.sin(dayIndex * 0.21 + rIdx * 0.7) * 0.5 + (seededNoise(dayIndex + rIdx * 101) - 0.5);

      for (const hourUtc of synopticHours) {
        const diurnal = Math.sin(((hourUtc - 5) / 14) * Math.PI);
        const tempC = Number((10.5 + summerBias * 6.5 - northFactor * 3.0 + diurnal * 3.2 + synopticWave * 2.2).toFixed(1));
        const spread = Math.max(0.4, 2.8 + summerBias * 2.1 + diurnal * 2.4 + synopticWave * 2.2);
        const dewPointC = Number((tempC - spread).toFixed(1));
        const lowCloudPct = Math.round(
          Math.max(0, Math.min(100, 52 - summerBias * 18 - diurnal * 10 + northFactor * 14 - synopticWave * 24))
        );
        const totalCloudPct = Math.round(Math.max(lowCloudPct, Math.min(100, lowCloudPct + 14)));
        const windKt = Number(
          Math.max(2, 11 + northFactor * 5 - summerBias * 2.5 - synopticWave * 4.5 + seededNoise(dayIndex * 31 + hourUtc) * 4).toFixed(1)
        );
        const gustKt = Number((windKt * (1.35 + seededNoise(dayIndex * 17 + hourUtc) * 0.35)).toFixed(1));
        const precipMm =
          lowCloudPct > 72 && seededNoise(dayIndex * 53 + hourUtc + rIdx) > 0.55
            ? Number((seededNoise(dayIndex * 19 + hourUtc) * 3.4).toFixed(1))
            : 0;
        const cloudBaseFt = computeCloudBaseFt(tempC, dewPointC, lowCloudPct);
        const visibilityKm = estimateVisibilityKmFromMet(tempC, dewPointC, precipMm, lowCloudPct, windKt);
        const dayStart = 7 - summerBias * 2.2;
        const dayEnd = 17 + summerBias * 3.0;
        const isDay = hourUtc >= dayStart && hourUtc <= dayEnd;

        records.push({
          regionKey: anchor.regionKey,
          dateIso,
          month,
          hourUtc,
          dayOfWeek,
          tempC,
          dewPointC,
          cloudBaseFt,
          lowCloudPct,
          totalCloudPct,
          visibilityKm,
          windKt,
          gustKt,
          precipMm,
          isDay,
        });
      }
    }
  }
  return records;
}

export async function getHistorical5YrWeather(): Promise<{
  startDate: string;
  endDate: string;
  source: 'open-meteo-live' | 'calibrated-fallback';
  records: RegionalHistoricalHour[];
}> {
  const now = new Date();
  const endObj = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 6));
  const startObj = new Date(Date.UTC(endObj.getUTCFullYear() - 5, endObj.getUTCMonth(), endObj.getUTCDate()));
  const startDate = formatYmd(startObj);
  const endDate = formatYmd(endObj);

  if (inMemoryArchiveCache && Date.now() - inMemoryArchiveCache.cachedAtMs < 12 * 3600 * 1000) {
    return inMemoryArchiveCache;
  }

  try {
    if (fs.existsSync(ARCHIVE_CACHE_PATH)) {
      const raw = fs.readFileSync(ARCHIVE_CACHE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as CachedArchivePayload;
      if (parsed.records?.length > 1000 && Date.now() - parsed.cachedAtMs < 24 * 3600 * 1000) {
        inMemoryArchiveCache = parsed;
        return parsed;
      }
    }
  } catch {
    // Ignore cache read failures
  }

  try {
    const lats = REGIONAL_ANCHORS.map((a) => a.lat.toFixed(3)).join(',');
    const lngs = REGIONAL_ANCHORS.map((a) => a.lng.toFixed(3)).join(',');
    const url =
      `https://archive-api.open-meteo.com/v1/archive?latitude=${lats}&longitude=${lngs}` +
      `&start_date=${startDate}&end_date=${endDate}` +
      `&hourly=temperature_2m,dew_point_2m,cloud_cover,cloud_cover_low,wind_speed_10m,wind_gusts_10m,precipitation,is_day` +
      `&wind_speed_unit=kn&timezone=UTC`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 22_000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) {
      throw new Error(`Open-Meteo Archive HTTP ${res.status}`);
    }

    const payload = (await res.json()) as Array<{
      hourly: {
        time: string[];
        temperature_2m: (number | null)[];
        dew_point_2m: (number | null)[];
        cloud_cover: (number | null)[];
        cloud_cover_low: (number | null)[];
        wind_speed_10m: (number | null)[];
        wind_gusts_10m: (number | null)[];
        precipitation: (number | null)[];
        is_day: (number | null)[];
      };
    }>;

    if (!Array.isArray(payload) || payload.length !== REGIONAL_ANCHORS.length) {
      throw new Error('Unexpected archive payload shape');
    }

    const records: RegionalHistoricalHour[] = [];
    // Sample every 6 hours (00, 06, 12, 18 UTC — shifted to 06, 09, 12, 15, 18 UTC for daytime resolution)
    // Taking hours 6, 9, 12, 15, 18, 21 keeps 5 years × 6 regions × 6 slots ≈ 65,700 real historical observations
    const keepHours = new Set([6, 9, 12, 15, 18, 21]);

    for (let rIdx = 0; rIdx < payload.length; rIdx++) {
      const regionKey = REGIONAL_ANCHORS[rIdx].regionKey;
      const h = payload[rIdx].hourly;
      for (let i = 0; i < h.time.length; i++) {
        const ts = h.time[i]; // "2021-12-02T12:00"
        const hourUtc = Number(ts.slice(11, 13));
        if (!keepHours.has(hourUtc)) continue;

        const tempC = h.temperature_2m[i];
        const dewPointC = h.dew_point_2m[i];
        const lowCloudPct = h.cloud_cover_low[i];
        const totalCloudPct = h.cloud_cover[i];
        const windKt = h.wind_speed_10m[i];
        const gustKt = h.wind_gusts_10m[i];
        const precipMm = h.precipitation[i] ?? 0;
        const isDay = (h.is_day[i] ?? 0) === 1;

        if (
          tempC === null ||
          dewPointC === null ||
          lowCloudPct === null ||
          totalCloudPct === null ||
          windKt === null ||
          gustKt === null
        ) {
          continue;
        }

        const dateIso = ts.slice(0, 10);
        const month = Number(ts.slice(5, 7));
        const dayOfWeek = new Date(`${dateIso}T00:00:00Z`).getUTCDay();
        const cloudBaseFt = computeCloudBaseFt(tempC, dewPointC, lowCloudPct);
        const visibilityKm = estimateVisibilityKmFromMet(tempC, dewPointC, precipMm, lowCloudPct, windKt);

        records.push({
          regionKey,
          dateIso,
          month,
          hourUtc,
          dayOfWeek,
          tempC,
          dewPointC,
          cloudBaseFt,
          lowCloudPct,
          totalCloudPct,
          visibilityKm,
          windKt,
          gustKt,
          precipMm,
          isDay,
        });
      }
    }

    const cached: CachedArchivePayload = {
      cachedAtMs: Date.now(),
      startDate,
      endDate,
      source: 'open-meteo-live',
      records,
    };
    inMemoryArchiveCache = cached;
    try {
      fs.writeFileSync(ARCHIVE_CACHE_PATH, JSON.stringify(cached), 'utf8');
    } catch {
      // Non-fatal if /tmp write fails
    }
    return cached;
  } catch (err) {
    console.warn('Open-Meteo 5-year archive fetch failed, using calibrated weather baseline:', err);
    const fallbackRecords = generateFallback5YrArchive(startDate, endDate);
    const cached: CachedArchivePayload = {
      cachedAtMs: Date.now(),
      startDate,
      endDate,
      source: 'calibrated-fallback',
      records: fallbackRecords,
    };
    inMemoryArchiveCache = cached;
    return cached;
  }
}

function generateFallbackTomorrowForecast(sectors: UkSector[], targetDateIso: string): Record<string, HourlyWeatherSnapshot[]> {
  const bySector: Record<string, HourlyWeatherSnapshot[]> = {};
  const month = Number(targetDateIso.slice(5, 7));
  const seasonAngle = ((month - 1) / 12) * 2 * Math.PI;
  const summerBias = -Math.cos(seasonAngle);

  for (let sIdx = 0; sIdx < sectors.length; sIdx++) {
    const sector = sectors[sIdx];
    const northFactor = (sector.lat - 50.3) / 7.2;
    const westFactor = (-sector.lng - 0.5) / 7.0;
    const hours: HourlyWeatherSnapshot[] = [];

    for (let h = 0; h < 24; h++) {
      const diurnal = Math.sin(((h - 5) / 14) * Math.PI);
      const wave = Math.sin(h * 0.25 + westFactor * 1.4) * 0.6;
      const tempC = Number((9.5 + summerBias * 5.8 - northFactor * 2.8 + Math.max(-0.5, diurnal) * 3.4).toFixed(1));
      const spread = Math.max(0.8, 3.2 + summerBias * 1.6 + Math.max(0, diurnal) * 2.9 - westFactor * 1.3);
      const dewPointC = Number((tempC - spread).toFixed(1));
      const lowCloudPct = Math.round(
        Math.max(5, Math.min(95, 36 - Math.max(0, diurnal) * 16 + northFactor * 22 + westFactor * 16 + wave * 12))
      );
      const totalCloudPct = Math.round(Math.max(lowCloudPct, Math.min(100, lowCloudPct + 16)));
      const windKt = Number(Math.max(4, 9.5 + northFactor * 6.5 + westFactor * 3.5 + Math.max(0, diurnal) * 2.5).toFixed(1));
      const gustKt = Number((windKt * 1.38).toFixed(1));
      const precipMm = lowCloudPct > 78 && h >= 13 && h <= 17 && northFactor > 0.45 ? 0.8 : 0;
      const cloudBaseFt = computeCloudBaseFt(tempC, dewPointC, lowCloudPct);
      const visibilityKm = estimateVisibilityKmFromMet(tempC, dewPointC, precipMm, lowCloudPct, windKt);
      const isDay = h >= 8 - Math.round(summerBias * 2) && h <= 16 + Math.round(summerBias * 3);

      hours.push({
        tempC,
        dewPointC,
        cloudBaseFt,
        lowCloudPct,
        totalCloudPct,
        visibilityKm,
        windKt,
        gustKt,
        precipMm,
        isDay,
      });
    }
    bySector[sector.id] = hours;
  }

  return bySector;
}

export async function getTomorrowUkForecast(sectors: UkSector[]): Promise<{
  targetDateIso: string;
  dayName: string;
  isWeekend: boolean;
  source: 'open-meteo-live' | 'calibrated-fallback';
  bySector: Record<string, HourlyWeatherSnapshot[]>;
}> {
  const tomorrow = getTargetTomorrowUtc();

  if (
    inMemoryForecastCache &&
    inMemoryForecastCache.targetDateIso === tomorrow.dateIso &&
    Date.now() - inMemoryForecastCache.cachedAtMs < 30 * 60 * 1000
  ) {
    return {
      targetDateIso: tomorrow.dateIso,
      dayName: tomorrow.dayName,
      isWeekend: tomorrow.isWeekend,
      source: inMemoryForecastCache.source,
      bySector: inMemoryForecastCache.bySector,
    };
  }

  try {
    const lats = sectors.map((s) => s.lat.toFixed(4)).join(',');
    const lngs = sectors.map((s) => s.lng.toFixed(4)).join(',');
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lngs}` +
      `&hourly=temperature_2m,dew_point_2m,cloud_cover,cloud_cover_low,visibility,wind_speed_10m,wind_gusts_10m,precipitation,is_day` +
      `&wind_speed_unit=kn&timezone=UTC&forecast_days=2`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14_000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) {
      throw new Error(`Open-Meteo Forecast HTTP ${res.status}`);
    }

    const payload = (await res.json()) as Array<{
      hourly: {
        time: string[];
        temperature_2m: (number | null)[];
        dew_point_2m: (number | null)[];
        cloud_cover: (number | null)[];
        cloud_cover_low: (number | null)[];
        visibility: (number | null)[];
        wind_speed_10m: (number | null)[];
        wind_gusts_10m: (number | null)[];
        precipitation: (number | null)[];
        is_day: (number | null)[];
      };
    }>;

    if (!Array.isArray(payload) || payload.length !== sectors.length) {
      throw new Error('Unexpected Open-Meteo Forecast response length');
    }

    const bySector: Record<string, HourlyWeatherSnapshot[]> = {};
    for (let sIdx = 0; sIdx < sectors.length; sIdx++) {
      const sector = sectors[sIdx];
      const h = payload[sIdx].hourly;
      const hours: HourlyWeatherSnapshot[] = [];

      for (let i = 0; i < h.time.length; i++) {
        if (!h.time[i].startsWith(tomorrow.dateIso)) continue;
        const tempC = h.temperature_2m[i] ?? 10;
        const dewPointC = h.dew_point_2m[i] ?? 6;
        const lowCloudPct = h.cloud_cover_low[i] ?? 40;
        const totalCloudPct = h.cloud_cover[i] ?? lowCloudPct;
        const rawVisM = h.visibility[i];
        const windKt = h.wind_speed_10m[i] ?? 10;
        const gustKt = h.wind_gusts_10m[i] ?? windKt * 1.35;
        const precipMm = h.precipitation[i] ?? 0;
        const isDay = (h.is_day[i] ?? 0) === 1;
        const cloudBaseFt = computeCloudBaseFt(tempC, dewPointC, lowCloudPct);
        const visibilityKm =
          rawVisM !== null && rawVisM !== undefined
            ? Number(Math.min(40, rawVisM / 1000).toFixed(1))
            : estimateVisibilityKmFromMet(tempC, dewPointC, precipMm, lowCloudPct, windKt);

        hours.push({
          tempC: Number(tempC.toFixed(1)),
          dewPointC: Number(dewPointC.toFixed(1)),
          cloudBaseFt,
          lowCloudPct: Math.round(lowCloudPct),
          totalCloudPct: Math.round(totalCloudPct),
          visibilityKm,
          windKt: Number(windKt.toFixed(1)),
          gustKt: Number(gustKt.toFixed(1)),
          precipMm: Number(precipMm.toFixed(2)),
          isDay,
        });
      }

      if (hours.length < 24) {
        throw new Error(`Incomplete forecast hours for ${sector.id}: ${hours.length}`);
      }
      bySector[sector.id] = hours.slice(0, 24);
    }

    inMemoryForecastCache = {
      targetDateIso: tomorrow.dateIso,
      cachedAtMs: Date.now(),
      source: 'open-meteo-live',
      bySector,
    };

    return {
      targetDateIso: tomorrow.dateIso,
      dayName: tomorrow.dayName,
      isWeekend: tomorrow.isWeekend,
      source: 'open-meteo-live',
      bySector,
    };
  } catch (err) {
    console.warn('Open-Meteo next-day forecast fetch failed, using calibrated forecast fallback:', err);
    const fallbackBySector = generateFallbackTomorrowForecast(sectors, tomorrow.dateIso);
    inMemoryForecastCache = {
      targetDateIso: tomorrow.dateIso,
      cachedAtMs: Date.now(),
      source: 'calibrated-fallback',
      bySector: fallbackBySector,
    };
    return {
      targetDateIso: tomorrow.dateIso,
      dayName: tomorrow.dayName,
      isWeekend: tomorrow.isWeekend,
      source: 'calibrated-fallback',
      bySector: fallbackBySector,
    };
  }
}

export function getRegionBaseWeight(regionKey: string): number {
  switch (regionKey) {
    case 'South East & London':
      return 0.92;
    case 'Midlands & East':
      return 0.81;
    case 'South & South West':
      return 0.72;
    case 'North & Wales':
      return 0.67;
    case 'Scotland':
      return 0.56;
    case 'Northern Ireland':
      return 0.51;
    default:
      return 0.65;
  }
}
