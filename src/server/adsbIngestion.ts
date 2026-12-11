import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UK_SECTORS, type UkSector } from '../shared/ukAirspace.ts';
import { getRegionBaseWeight, type RegionalHistoricalHour } from './weatherService.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CUSTOM_ADSB_CACHE_PATH = '/tmp/uk_aerodensity_custom_adsb_v1.json';

function resolveBundledAdsbCsvPath(): string | null {
  const candidates = [
    path.resolve(__dirname, '../../data/uk_adsb_empirical_2023_2026.csv'),
    path.resolve(__dirname, 'data/uk_adsb_empirical_2023_2026.csv'),
    path.resolve(process.cwd(), 'data/uk_adsb_empirical_2023_2026.csv'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const UK_REGIONS = [
  'South East & London',
  'South & South West',
  'Midlands & East',
  'North & Wales',
  'Scotland',
  'Northern Ireland',
] as const;

const DAILY_PROJECTION_HOURS = [6, 9, 10, 12, 14, 15, 18, 21] as const;

export class AdsbValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdsbValidationError';
  }
}

export interface StoredAdsbDataset {
  datasetName: string;
  uploadedAtIso: string;
  format: 'csv' | 'json';
  importedRows: number;
  dateRangeStart: string;
  dateRangeEnd: string;
  /** Keyed by `${regionKey}|${dateIso}|${synopticHourUtc}` -> mean congestion score (1..99) */
  hourlyLookup: Record<string, number>;
}

let inMemoryAdsbDataset: StoredAdsbDataset | null | undefined = undefined;
let forceSimulatedMode = false;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function normalizeDateIso(raw: string): { dateIso: string; parsedHour?: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // ISO timestamp: 2026-06-14T14:00:00Z or 2026-06-14 14:00
  const isoTsMatch = /^(\d{4}-\d{2}-\d{2})[T\s](\d{1,2})(?::\d{2})?/.exec(trimmed);
  if (isoTsMatch) {
    const h = Number(isoTsMatch[2]);
    return {
      dateIso: isoTsMatch[1],
      parsedHour: Number.isFinite(h) && h >= 0 && h <= 23 ? h : undefined,
    };
  }

  // Standard YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return { dateIso: trimmed };
  }

  // UK DD/MM/YYYY format
  const ukMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (ukMatch) {
    const dd = ukMatch[1].padStart(2, '0');
    const mm = ukMatch[2].padStart(2, '0');
    const yyyy = ukMatch[3];
    return { dateIso: `${yyyy}-${mm}-${dd}` };
  }

  return null;
}

function resolveRegionOrSector(rawRegion?: string, rawSector?: string): { regionKeys: string[]; sector?: UkSector } {
  if (rawSector && rawSector.trim()) {
    const token = rawSector.trim().toLowerCase();
    const matchedSector = UK_SECTORS.find(
      (s) =>
        s.id.toLowerCase() === token ||
        s.icaoOrCode.toLowerCase() === token ||
        s.name.toLowerCase() === token ||
        s.name.toLowerCase().includes(token)
    );
    if (matchedSector) {
      return { regionKeys: [matchedSector.region], sector: matchedSector };
    }
  }

  if (rawRegion && rawRegion.trim()) {
    const r = rawRegion.trim().toLowerCase();
    if (r === 'uk' || r === 'all' || r === 'national') {
      return { regionKeys: [...UK_REGIONS] };
    }
    const exactOrPartial = UK_REGIONS.find((reg) => {
      const low = reg.toLowerCase();
      return (
        low === r ||
        low.includes(r) ||
        (r.includes('south east') && reg === 'South East & London') ||
        (r.includes('london') && reg === 'South East & London') ||
        (r.includes('south west') && reg === 'South & South West') ||
        (r.includes('midland') && reg === 'Midlands & East') ||
        (r.includes('east') && !r.includes('south') && reg === 'Midlands & East') ||
        ((r.includes('north') || r.includes('wales')) && !r.includes('ireland') && reg === 'North & Wales') ||
        (r.includes('scot') && reg === 'Scotland') ||
        (r.includes('ireland') && reg === 'Northern Ireland')
      );
    });
    if (exactOrPartial) {
      return { regionKeys: [exactOrPartial] };
    }
  }

  // Default: UK-wide observation distributed across all 6 regions
  return { regionKeys: [...UK_REGIONS] };
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseRawRecords(filename: string, content: string): { format: 'csv' | 'json'; rows: Record<string, unknown>[] } {
  const trimmed = content.trim().replace(/^\uFEFF/, '');
  if (!trimmed) {
    throw new AdsbValidationError('Uploaded file is empty.');
  }

  const looksJson = filename.toLowerCase().endsWith('.json') || trimmed.startsWith('[') || trimmed.startsWith('{');
  if (looksJson) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return { format: 'json', rows: parsed as Record<string, unknown>[] };
      }
      if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        const arr = obj.records ?? obj.data ?? obj.observations ?? obj.movements;
        if (Array.isArray(arr)) {
          return { format: 'json', rows: arr as Record<string, unknown>[] };
        }
      }
      throw new AdsbValidationError(
        'JSON file must contain an array of records or an object with a "records" / "data" array.'
      );
    } catch (err) {
      if (err instanceof AdsbValidationError) throw err;
      throw new AdsbValidationError('Invalid JSON syntax in uploaded ADS-B file.');
    }
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  if (lines.length < 2) {
    throw new AdsbValidationError('CSV file must include a header row and at least one observation row.');
  }

  const headerLine = lines[0];
  const delimiter = headerLine.includes('\t') ? '\t' : headerLine.includes(';') ? ';' : ',';
  const headers = parseCsvLine(headerLine, delimiter).map((h) => h.trim());

  const rows: Record<string, unknown>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = parseCsvLine(lines[i], delimiter);
    const rec: Record<string, unknown> = {};
    for (let c = 0; c < headers.length; c++) {
      if (headers[c]) {
        rec[headers[c]] = vals[c] ?? '';
      }
    }
    rows.push(rec);
  }

  return { format: 'csv', rows };
}

function pickField(row: Record<string, unknown>, aliases: string[]): unknown {
  const lowerMap = new Map<string, unknown>();
  for (const [k, v] of Object.entries(row)) {
    lowerMap.set(k.toLowerCase().replace(/[\s-]+/g, '_'), v);
  }
  for (const alias of aliases) {
    const val = lowerMap.get(alias.toLowerCase());
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return val;
    }
  }
  return undefined;
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const cleaned = val.replace(/,/g, '').trim();
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export const BUNDLED_ADSB_DATASET_NAME = 'uk_adsb_empirical_2023_2026.csv (adsb.lol 2023–2026)';

/** Identifies a dataset for model caching. The bundled one is the same on every load. */
export function adsbDatasetStamp(ds: StoredAdsbDataset): string {
  return ds.datasetName === BUNDLED_ADSB_DATASET_NAME ? `${ds.datasetName}|bundled` : `${ds.datasetName}|${ds.uploadedAtIso}`;
}

/**
 * Name and stamp of the dataset getActiveAdsbDataset() would return, without parsing
 * the 4 MB bundled CSV when nothing else has loaded it yet (lets a pre-trained model start instantly).
 */
export function peekActiveAdsbDataset(): { name: string; stamp: string } | null {
  if (forceSimulatedMode) return null;
  if (inMemoryAdsbDataset === undefined) {
    let hasCustom = false;
    try {
      hasCustom = fs.existsSync(CUSTOM_ADSB_CACHE_PATH);
    } catch {
      hasCustom = false;
    }
    if (!hasCustom && resolveBundledAdsbCsvPath()) {
      return { name: BUNDLED_ADSB_DATASET_NAME, stamp: `${BUNDLED_ADSB_DATASET_NAME}|bundled` };
    }
  }
  const ds = getActiveAdsbDataset();
  return ds ? { name: ds.datasetName, stamp: adsbDatasetStamp(ds) } : null;
}

export function getActiveAdsbDataset(): StoredAdsbDataset | null {
  if (forceSimulatedMode) {
    return null;
  }
  if (inMemoryAdsbDataset !== undefined) {
    return inMemoryAdsbDataset;
  }
  try {
    if (fs.existsSync(CUSTOM_ADSB_CACHE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CUSTOM_ADSB_CACHE_PATH, 'utf8')) as StoredAdsbDataset;
      if (raw && raw.hourlyLookup && typeof raw.hourlyLookup === 'object') {
        inMemoryAdsbDataset = raw;
        return raw;
      }
    }
  } catch {
    // Ignore corrupted cache
  }
  try {
    const bundledPath = resolveBundledAdsbCsvPath();
    if (bundledPath) {
      const rawCsv = fs.readFileSync(bundledPath, 'utf8');
      const bundled = buildDatasetFromContent(BUNDLED_ADSB_DATASET_NAME, rawCsv);
      inMemoryAdsbDataset = bundled;
      return bundled;
    }
  } catch (err) {
    console.warn('Failed to load bundled empirical UK ADS-B dataset:', err);
  }
  inMemoryAdsbDataset = null;
  return null;
}

export function lookupEmpiricalAdsbTarget(rec: RegionalHistoricalHour): number | null {
  const ds = getActiveAdsbDataset();
  if (!ds) return null;
  const exact = ds.hourlyLookup[`${rec.regionKey}|${rec.dateIso}|${rec.hourUtc}`];
  if (typeof exact === 'number') return exact;
  // Allow ±1h matching when offline weather fallback uses [6, 10, 14, 18] vs [6, 9, 12, 15, 18, 21]
  const minus1 = ds.hourlyLookup[`${rec.regionKey}|${rec.dateIso}|${rec.hourUtc - 1}`];
  if (typeof minus1 === 'number') return minus1;
  const plus1 = ds.hourlyLookup[`${rec.regionKey}|${rec.dateIso}|${rec.hourUtc + 1}`];
  return typeof plus1 === 'number' ? plus1 : null;
}

export function clearAdsbDataset(): void {
  forceSimulatedMode = true;
  inMemoryAdsbDataset = null;
  try {
    if (fs.existsSync(CUSTOM_ADSB_CACHE_PATH)) {
      fs.unlinkSync(CUSTOM_ADSB_CACHE_PATH);
    }
  } catch {
    // Best-effort cleanup
  }
}

function buildDatasetFromContent(filename: string, content: string): StoredAdsbDataset {
  const { format, rows } = parseRawRecords(filename, content);

  const accum = new Map<string, { sum: number; count: number }>();
  let importedRows = 0;
  let minDate = '9999-99-99';
  let maxDate = '0000-00-00';

  for (const row of rows) {
    const rawDate = pickField(row, [
      'date',
      'date_iso',
      'dateiso',
      'timestamp',
      'datetime',
      'time',
      'flight_date',
      'day',
    ]);
    if (rawDate === undefined) continue;

    const dateParsed = normalizeDateIso(String(rawDate));
    if (!dateParsed) continue;

    const rawHour = pickField(row, ['hour_utc', 'hourutc', 'hour', 'utc_hour', 'synoptic_hour']);
    const explicitHour = rawHour !== undefined ? toFiniteNumber(rawHour) : null;
    const hourUtc =
      explicitHour !== null && explicitHour >= 0 && explicitHour <= 23
        ? Math.round(explicitHour)
        : dateParsed.parsedHour;

    const rawRegion = pickField(row, ['region', 'region_key', 'regionkey', 'uk_region', 'area']);
    const rawSector = pickField(row, ['icao', 'icao_or_code', 'sector', 'sector_id', 'sectorid', 'airfield', 'aerodrome']);
    const { regionKeys, sector } = resolveRegionOrSector(
      rawRegion !== undefined ? String(rawRegion) : undefined,
      rawSector !== undefined ? String(rawSector) : undefined
    );

    const rawScore = toFiniteNumber(
      pickField(row, [
        'congestion_index',
        'congestion_score',
        'congestionscore',
        'congestion',
        'density_index',
        'score',
      ])
    );
    const rawAircraft = toFiniteNumber(
      pickField(row, [
        'aircraft_25nm',
        'aircraft_count',
        'aircraftcount',
        'projected_aircraft',
        'aircraft',
        'adsb_count',
        'adsb_aircraft',
        'count',
      ])
    );
    const rawMovements = toFiniteNumber(
      pickField(row, ['caa_movements', 'movements', 'daily_movements', 'hourly_movements', 'atm'])
    );

    if (rawScore === null && rawAircraft === null && rawMovements === null) {
      continue;
    }

    importedRows += 1;
    if (dateParsed.dateIso < minDate) minDate = dateParsed.dateIso;
    if (dateParsed.dateIso > maxDate) maxDate = dateParsed.dateIso;

    for (const regionKey of regionKeys) {
      const regionPrior = getRegionBaseWeight(regionKey);
      const baseWeight = sector ? sector.baseTrafficWeight : regionPrior;
      const sectorMultiplier = sector
        ? 0.62 + 0.48 * sector.baseTrafficWeight + 0.16 * sector.tmaPinchFactor
        : 1.0;

      // Determine normalized regional congestion score (1..99)
      let baseRegionalScore: number;
      if (rawScore !== null) {
        baseRegionalScore = sector ? rawScore / sectorMultiplier : rawScore;
      } else if (rawAircraft !== null) {
        const capacityScale = 24 * (0.6 + baseWeight * 0.6);
        const sectorEquivScore = (rawAircraft / Math.max(4, capacityScale)) * 100;
        baseRegionalScore = sector ? sectorEquivScore / sectorMultiplier : sectorEquivScore;
      } else {
        const mov = rawMovements ?? 0;
        if (hourUtc !== undefined) {
          // Hourly airfield movements (~32 movements/hr corresponds to busy GA circuit saturation ~78/100)
          baseRegionalScore = (mov / 32) * 78;
        } else {
          // Daily CAA airfield movements (~180 movements/day corresponds to mean daytime ~64/100)
          baseRegionalScore = (mov / 180) * 64;
        }
      }

      if (hourUtc !== undefined) {
        const clampedHour = clamp(Math.round(hourUtc), 0, 23);
        const key = `${regionKey}|${dateParsed.dateIso}|${clampedHour}`;
        const prev = accum.get(key) ?? { sum: 0, count: 0 };
        prev.sum += clamp(baseRegionalScore, 1, 99);
        prev.count += 1;
        accum.set(key, prev);
      } else {
        // Daily record without hour: project across UK daytime/evening synoptic hours
        const diurnalMultipliers: Record<number, number> = {
          6: 0.28,
          9: 0.92,
          10: 1.12,
          12: 1.30,
          14: 1.28,
          15: 1.18,
          18: 0.65,
          21: 0.14,
        };
        for (const synH of DAILY_PROJECTION_HOURS) {
          const key = `${regionKey}|${dateParsed.dateIso}|${synH}`;
          const prev = accum.get(key) ?? { sum: 0, count: 0 };
          prev.sum += clamp(baseRegionalScore * diurnalMultipliers[synH], 1, 99);
          prev.count += 1;
          accum.set(key, prev);
        }
      }
    }
  }

  if (importedRows === 0 || accum.size === 0) {
    throw new AdsbValidationError(
      'No valid ADS-B or CAA movement rows found. Expected columns like date (YYYY-MM-DD), optional hour_utc (0-23), optional icao/region, and one of congestion_index, aircraft_25nm, or caa_movements.'
    );
  }

  const hourlyLookup: Record<string, number> = {};
  for (const [key, { sum, count }] of accum.entries()) {
    hourlyLookup[key] = Number(clamp(sum / count, 1, 99).toFixed(2));
  }

  return {
    datasetName: filename || `uk-adsb.${format}`,
    uploadedAtIso: new Date().toISOString(),
    format,
    importedRows,
    dateRangeStart: minDate,
    dateRangeEnd: maxDate,
    hourlyLookup,
  };
}

export function ingestAdsbDataset(filename: string, content: string): StoredAdsbDataset {
  const stored = buildDatasetFromContent(filename, content);
  forceSimulatedMode = false;
  inMemoryAdsbDataset = stored;
  try {
    fs.writeFileSync(CUSTOM_ADSB_CACHE_PATH, JSON.stringify(stored), 'utf8');
  } catch {
    // Non-fatal if /tmp write fails
  }
  return stored;
}

export function generateSampleEmpiricalAdsbCsv(weatherRecords: RegionalHistoricalHour[]): string {
  try {
    const bundledPath = resolveBundledAdsbCsvPath();
    if (bundledPath) {
      return fs.readFileSync(bundledPath, 'utf8');
    }
  } catch {
    // Fall back to generated CSV if bundled file is unavailable
  }
  const representativeByRegion: Record<string, UkSector> = {
    'South East & London': UK_SECTORS.find((s) => s.id === 'egtb') ?? UK_SECTORS[0],
    'South & South West': UK_SECTORS.find((s) => s.id === 'egla') ?? UK_SECTORS[0],
    'Midlands & East': UK_SECTORS.find((s) => s.id === 'egsu') ?? UK_SECTORS[0],
    'North & Wales': UK_SECTORS.find((s) => s.id === 'egnh') ?? UK_SECTORS[0],
    Scotland: UK_SECTORS.find((s) => s.id === 'egpt') ?? UK_SECTORS[0],
    'Northern Ireland': UK_SECTORS.find((s) => s.id === 'egad') ?? UK_SECTORS[0],
  };

  // Sample recent 2025-2026 synoptic observations across all 6 UK regions
  const recent = weatherRecords.filter((r) => r.dateIso >= '2025-06-01');
  const stride = Math.max(1, Math.floor(recent.length / 720));
  const lines = [
    'date,hour_utc,icao,region,aircraft_25nm,caa_movements,congestion_index,source',
  ];

  for (let i = 0; i < recent.length && lines.length <= 721; i += stride) {
    const r = recent[i];
    const sector = representativeByRegion[r.regionKey] ?? UK_SECTORS[0];
    const isWeekend = r.dayOfWeek === 0 || r.dayOfWeek === 6;

    const ceilingFactor = clamp((r.cloudBaseFt - 800) / 3600, 0, 1);
    const visFactor = clamp((r.visibilityKm - 3) / 15, 0, 1);
    const windPenalty = Math.exp(-Math.max(0, r.gustKt - 17) / 14);
    const dryPenalty = 1 / (1 + r.precipMm * 3.5);
    const solar = r.isDay ? Math.exp(-Math.pow(r.hourUtc - 13, 2) / 16) : 0.04;
    const wkndBoost = isWeekend ? 1.38 : 1.0;

    // Empirical-style observation with realistic airfield fly-in spikes
    const wave = Math.sin(i * 1.73 + sector.lat) * 4.2;
    const sectorMult = 0.62 + 0.48 * sector.baseTrafficWeight + 0.16 * sector.tmaPinchFactor;
    const score = clamp(
      (5 + 88 * solar * ceilingFactor * visFactor * windPenalty * dryPenalty * wkndBoost * (0.6 + 0.4 * sector.baseTrafficWeight) + wave) *
        sectorMult,
      2,
      98
    );

    const ac25nm = Math.max(0, Math.round((score / 100) * 24 * (0.6 + sector.baseTrafficWeight * 0.6)));
    const hourlyMovements = Math.max(0, Math.round((score / 100) * 34));
    lines.push(
      `${r.dateIso},${r.hourUtc},${sector.icaoOrCode},"${r.regionKey}",${ac25nm},${hourlyMovements},${score.toFixed(1)},opensky-caa-uk-sample`
    );
  }

  return lines.join('\n') + '\n';
}
