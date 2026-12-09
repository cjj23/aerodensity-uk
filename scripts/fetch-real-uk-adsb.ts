import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { UK_SECTORS } from '../src/shared/ukAirspace.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

// Matches Open-Meteo 5-year archive synoptic hours: 06, 09, 12, 15, 18, 21 UTC
const TARGET_HEATMAP_FILES: Record<string, number> = {
  './heatmap/12.bin.ttf': 6,
  './heatmap/18.bin.ttf': 9,
  './heatmap/24.bin.ttf': 12,
  './heatmap/30.bin.ttf': 15,
  './heatmap/36.bin.ttf': 18,
  './heatmap/42.bin.ttf': 21,
};
const EXPECTED_SYNOPTIC_COUNT = Object.keys(TARGET_HEATMAP_FILES).length;

const ADSBLOL_REPOS = [
  'adsblol/globe_history_2023',
  'adsblol/globe_history_2024',
  'adsblol/globe_history_2025',
  'adsblol/globe_history_2026',
] as const;

const RELEASE_INDEX_CACHE_PATH = '/tmp/adsblol_releases_assets_v1.json';

interface RawAssetMeta {
  name: string;
  size: number;
  browser_download_url: string;
}

interface TarPart {
  name: string;
  size: number;
  start: number;
  end: number;
  cdnUrl: string;
}

interface ReleaseTagEntry {
  repo: string;
  tag: string;
  prio: number;
  tarAssets?: RawAssetMeta[];
}

export interface RegionalSynopticObservation {
  dateIso: string;
  hourUtc: number;
  regionKey: string;
  meanGaAircraft25nm: number;
  maxSectorGaAircraft25nm: number;
  meanAllLowAircraft25nm: number;
  uniqueGaAircraft30m: number;
  ukHighAltRef: number;
  congestionIndex: number;
}

function getGhToken(): string {
  try {
    return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
  } catch {
    return process.env.GITHUB_TOKEN ?? '';
  }
}

const GH_TOKEN = getGhToken();

async function fetchWithRetry(url: string, init: RequestInit, retries = 5): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 35_000);
    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      clearTimeout(timer);
      if ((res.status === 429 || res.status >= 500) && attempt + 1 < retries) {
        const delayMs = Math.round((450 * Math.pow(1.8, attempt)) + Math.random() * 250);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      const delayMs = Math.round((500 * Math.pow(1.8, attempt)) + Math.random() * 250);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function parseReleaseTagDateAndPrio(tag: string): { dateIso: string; prio: number } | null {
  if (tag.includes('tmp')) return null;
  const m = /^v(\d{4})\.(\d{2})\.(\d{2})-planes-readsb-(.+)$/.exec(tag);
  if (!m) return null;
  const dateIso = `${m[1]}-${m[2]}-${m[3]}`;
  if (dateIso < '2023-03-01') return null;
  const suffix = m[4];
  const prio = suffix === 'prod-0' ? 0 : suffix.startsWith('prod') ? 1 : suffix.startsWith('staging') ? 2 : 3;
  return { dateIso, prio };
}

function filterTarAssets(assets: RawAssetMeta[]): RawAssetMeta[] {
  return assets
    .filter((a) => (a.name.endsWith('.tar') || /\.tar\.[a-z]{2}$/.test(a.name)) && !a.name.endsWith('.sha256'))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function loadOrFetchReleaseIndex(forceRefresh = false): Promise<Record<string, ReleaseTagEntry>> {
  if (!forceRefresh && fs.existsSync(RELEASE_INDEX_CACHE_PATH)) {
    try {
      const stat = fs.statSync(RELEASE_INDEX_CACHE_PATH);
      if (Date.now() - stat.mtimeMs < 12 * 3600 * 1000) {
        const cached = JSON.parse(fs.readFileSync(RELEASE_INDEX_CACHE_PATH, 'utf8')) as Record<string, ReleaseTagEntry>;
        if (Object.keys(cached).length > 1000) {
          return cached;
        }
      }
    } catch {
      // Rebuild cache below
    }
  }

  console.log('Indexing adsb.lol 2023–2026 GitHub releases (paginated 100/page)...');
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'aerodensity-uk-adsb-harvester',
  };
  if (GH_TOKEN) {
    headers.Authorization = `Bearer ${GH_TOKEN}`;
  }

  const byDate: Record<string, ReleaseTagEntry> = {};

  for (const repo of ADSBLOL_REPOS) {
    for (let page = 1; page <= 15; page++) {
      const url = `https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`;
      const res = await fetchWithRetry(url, { headers });
      if (!res.ok) {
        throw new Error(`GitHub releases list failed (${res.status}) for ${repo} page ${page}`);
      }
      const list = (await res.json()) as Array<{
        tag_name: string;
        assets: RawAssetMeta[];
      }>;
      if (!Array.isArray(list) || list.length === 0) break;

      for (const rel of list) {
        const parsed = parseReleaseTagDateAndPrio(rel.tag_name);
        if (!parsed) continue;
        const tarAssets = filterTarAssets(rel.assets ?? []);
        if (tarAssets.length === 0) continue;

        const existing = byDate[parsed.dateIso];
        if (!existing || parsed.prio < existing.prio) {
          byDate[parsed.dateIso] = {
            repo,
            tag: rel.tag_name,
            prio: parsed.prio,
            tarAssets,
          };
        }
      }

      if (list.length < 100) break;
    }
  }

  try {
    fs.writeFileSync(RELEASE_INDEX_CACHE_PATH, JSON.stringify(byDate), 'utf8');
  } catch {
    // Non-fatal
  }
  console.log(`Indexed ${Object.keys(byDate).length} daily UK/global radar archives (>= 2023-03-01).`);
  return byDate;
}

async function getReleaseParts(entry: ReleaseTagEntry): Promise<{ parts: TarPart[]; totalSize: number }> {
  let tarAssets = entry.tarAssets;

  if (!tarAssets || tarAssets.length === 0) {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'aerodensity-uk-adsb-harvester',
    };
    if (GH_TOKEN) {
      headers.Authorization = `Bearer ${GH_TOKEN}`;
    }

    const apiRes = await fetchWithRetry(`https://api.github.com/repos/${entry.repo}/releases/tags/${entry.tag}`, {
      headers,
    });
    if (!apiRes.ok) {
      throw new Error(`GitHub release lookup failed (${apiRes.status}) for ${entry.repo}@${entry.tag}`);
    }
    const releaseJson = (await apiRes.json()) as { assets: RawAssetMeta[] };
    tarAssets = filterTarAssets(releaseJson.assets ?? []);
  }

  if (tarAssets.length === 0) {
    throw new Error(`No .tar.* assets in ${entry.repo}@${entry.tag}`);
  }

  // Resolve fresh signed CDN redirect URLs right before byte-range reads
  const resolved = await Promise.all(
    tarAssets.map(async (asset) => {
      const r = await fetchWithRetry(asset.browser_download_url, {
        headers: { Range: 'bytes=0-0', 'User-Agent': 'aerodensity-uk-adsb-harvester' },
        redirect: 'follow',
      });
      await r.arrayBuffer();
      return { name: asset.name, size: asset.size, cdnUrl: r.url };
    })
  );

  const parts: TarPart[] = [];
  let cum = 0;
  for (const item of resolved) {
    parts.push({
      name: item.name,
      size: item.size,
      start: cum,
      end: cum + item.size,
      cdnUrl: item.cdnUrl,
    });
    cum += item.size;
  }

  return { parts, totalSize: cum };
}

async function vread(parts: TarPart[], offset: number, length: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let rem = length;
  let cur = offset;

  for (const p of parts) {
    if (rem <= 0) break;
    if (cur >= p.end || cur + rem <= p.start) continue;
    const pOff = Math.max(0, cur - p.start);
    const take = Math.min(rem, p.end - (p.start + pOff));
    const res = await fetchWithRetry(p.cdnUrl, {
      headers: {
        Range: `bytes=${pOff}-${pOff + take - 1}`,
        'User-Agent': 'aerodensity-uk-adsb-harvester',
      },
    });
    if (!res.ok && res.status !== 206) {
      throw new Error(`CDN Range HTTP ${res.status} on ${p.name}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    chunks.push(buf);
    cur += buf.length;
    rem -= buf.length;
  }

  return Buffer.concat(chunks);
}

function parseTarHeader(hdr: Buffer): { valid: boolean; name: string; size: number } {
  if (hdr.length < 512) return { valid: false, name: '', size: 0 };
  const magic = hdr.subarray(257, 262).toString('ascii');
  if (magic !== 'ustar') return { valid: false, name: '', size: 0 };
  const nulIdx = hdr.indexOf(0, 0);
  const nameEnd = nulIdx >= 0 && nulIdx < 100 ? nulIdx : 100;
  const name = hdr.subarray(0, nameEnd).toString('utf8');
  const sizeRaw = hdr.subarray(124, 136).toString('ascii').replace(/\0/g, '').trim();
  const size = sizeRaw ? parseInt(sizeRaw, 8) : 0;
  return { valid: Number.isFinite(size), name, size };
}

async function locateHeatmapFiles(
  parts: TarPart[],
  totalSize: number
): Promise<Array<{ hourUtc: number; offset: number; size: number }>> {
  let hmStart: number | null = null;

  // 1) Fast path: check start of tar archive (e.g., 2026 archives put ./heatmap/ near byte 0)
  let off = 0;
  for (let step = 0; step < 15 && off + 512 <= totalSize; step++) {
    const hdr = await vread(parts, off, 512);
    const parsed = parseTarHeader(hdr);
    if (!parsed.valid) break;
    if (parsed.name === './heatmap/' || parsed.name.startsWith('./heatmap/')) {
      hmStart = off;
      break;
    }
    if (parsed.name.startsWith('./traces/')) {
      break;
    }
    off += 512 + Math.ceil(parsed.size / 512) * 512;
  }

  // 2) Binary search if ./traces/ preceded ./heatmap/
  if (hmStart === null) {
    const probeWindow = 262_144; // 256 KB
    const probe = async (pos: number): Promise<'before' | 'heatmap_or_after'> => {
      const aligned = Math.floor(pos / 512) * 512;
      const chunk = await vread(parts, aligned, Math.min(probeWindow, totalSize - aligned));
      for (let b = 0; b + 512 <= chunk.length; b += 512) {
        if (chunk.subarray(b + 257, b + 262).toString('ascii') === 'ustar') {
          const nul = chunk.indexOf(0, b);
          const nm = chunk.subarray(b, nul >= b && nul < b + 100 ? nul : b + 100).toString('utf8');
          if (nm.startsWith('./traces/')) return 'before';
          if (nm.startsWith('./heatmap/') || nm.startsWith('./acas/')) return 'heatmap_or_after';
        }
      }
      return 'heatmap_or_after';
    };

    let lo = 0;
    let hi = Math.max(0, totalSize - probeWindow);
    while (hi - lo > 524_288) {
      const mid = Math.floor((lo + hi) / 2);
      const kind = await probe(mid);
      if (kind === 'before') {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    let scan = Math.floor(lo / 512) * 512;
    const maxScan = Math.min(totalSize, hi + 2 * 1024 * 1024);
    while (scan < maxScan && hmStart === null) {
      const chunk = await vread(parts, scan, Math.min(1048_576, totalSize - scan));
      if (chunk.length < 512) break;
      for (let b = 0; b + 512 <= chunk.length; b += 512) {
        if (chunk.subarray(b + 257, b + 262).toString('ascii') === 'ustar') {
          const nul = chunk.indexOf(0, b);
          const nm = chunk.subarray(b, nul >= b && nul < b + 100 ? nul : b + 100).toString('utf8');
          if (nm === './heatmap/' || nm.startsWith('./heatmap/')) {
            hmStart = scan + b;
            break;
          }
        }
      }
      scan += chunk.length;
    }
  }

  if (hmStart === null) {
    throw new Error('Could not locate ./heatmap/ in tar archive');
  }

  // 3) Walk the contiguous ./heatmap/ headers
  const targets: Array<{ hourUtc: number; offset: number; size: number }> = [];
  let cursor = hmStart;
  for (let idx = 0; idx < 80 && cursor + 512 <= totalSize && targets.length < EXPECTED_SYNOPTIC_COUNT; idx++) {
    const hdr = await vread(parts, cursor, 512);
    const parsed = parseTarHeader(hdr);
    if (!parsed.valid) break;
    if (!parsed.name.startsWith('./heatmap/')) break;
    const wantHour = TARGET_HEATMAP_FILES[parsed.name];
    if (wantHour !== undefined && parsed.size > 0) {
      targets.push({ hourUtc: wantHour, offset: cursor + 512, size: parsed.size });
    }
    cursor += 512 + Math.ceil(parsed.size / 512) * 512;
  }

  return targets;
}

// Precompute sector geometry for ultra-fast inner-loop distance checks
const SECTOR_META = UK_SECTORS.map((s) => ({
  id: s.id,
  icao: s.icaoOrCode,
  region: s.region,
  lat: s.lat,
  lng: s.lng,
  cosLat: Math.cos((s.lat * Math.PI) / 180),
  baseTrafficWeight: s.baseTrafficWeight,
  tmaPinchFactor: s.tmaPinchFactor,
}));

function decodeHeatmapHour(
  dateIso: string,
  hourUtc: number,
  gzBuf: Buffer
): {
  ukHighAltRef: number;
  byRegion: RegionalSynopticObservation[];
} {
  const raw = zlib.gunzipSync(gzBuf);
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const totalEntries = Math.floor(raw.byteLength / 16);
  if (totalEntries < 10) {
    throw new Error(`Empty heatmap buffer for ${dateIso} ${hourUtc}Z`);
  }

  const rawSlices = dv.getUint32(0, true);
  const numSlices = rawSlices >= 10 && rawSlices <= 1000 ? rawSlices : 180;
  const startIdx = rawSlices >= 10 && rawSlices <= 1000 ? numSlices : 0;

  const nSectors = SECTOR_META.length;
  const gaPings = new Float64Array(nSectors);
  const allLowPings = new Float64Array(nSectors);
  const uniqueGaSets = Array.from({ length: nSectors }, () => new Set<number>());
  let ukHighAltPings = 0;

  for (let i = startIdx; i < totalEntries; i++) {
    const base = i * 16;
    const lat = dv.getInt32(base + 4, true);
    // Quick bounding-box reject for UK (49.85°N .. 58.65°N)
    if (lat < 49_850_000 || lat > 58_650_000) continue;

    const lon = dv.getInt32(base + 8, true);
    // Quick bounding-box reject for UK (-8.35°W .. +2.10°E)
    if (lon < -8_350_000 || lon > 2_100_000) continue;

    const alt = dv.getInt16(base + 12, true);
    if (alt >= 800 && alt <= 2000) {
      // High-altitude UK overflight reference (20,000 ft - 50,000 ft)
      ukHighAltPings += 1;
      continue;
    }

    // Airborne sub-5,000 ft AMSL: 1 <= alt <= 200 (25 ft to 5,000 ft; excludes -123 on-ground)
    if (alt < 1 || alt > 200) continue;

    const gs = dv.getInt16(base + 14, true);
    const isGaVfrSpeed = gs < 0 || gs <= 1650; // <= 165.0 kt (excludes fast commercial jets on ILS)
    const hexId = dv.getUint32(base, true) & 0x00ffffff;
    const latDeg = lat * 1e-6;
    const lonDeg = lon * 1e-6;

    for (let s = 0; s < nSectors; s++) {
      const sec = SECTOR_META[s];
      const dLatNm = (latDeg - sec.lat) * 60.0;
      if (dLatNm < -25.0 || dLatNm > 25.0) continue;
      const dLonNm = (lonDeg - sec.lng) * 60.0 * sec.cosLat;
      if (dLatNm * dLatNm + dLonNm * dLonNm <= 625.0) {
        allLowPings[s] += 1;
        if (isGaVfrSpeed) {
          gaPings[s] += 1;
          uniqueGaSets[s].add(hexId);
        }
      }
    }
  }

  const ukHighAltRef = Number((ukHighAltPings / numSlices).toFixed(2));

  // Aggregate by the 6 UK Regions
  const regionMap = new Map<
    string,
    {
      gaSum: number;
      gaMax: number;
      allLowSum: number;
      uniqueHex: Set<number>;
      normScoreSum: number;
      sectorCount: number;
    }
  >();

  for (let s = 0; s < nSectors; s++) {
    const sec = SECTOR_META[s];
    const gaSim = gaPings[s] / numSlices;
    const allSim = allLowPings[s] / numSlices;

    const sectorCapacityScale = 20 * (0.5 + sec.baseTrafficWeight * 0.5);
    const sectorEquivScore = (gaSim / sectorCapacityScale) * 100;
    const sectorMult = 0.62 + 0.48 * sec.baseTrafficWeight + 0.16 * sec.tmaPinchFactor;
    const regionalEquivScore = sectorEquivScore / sectorMult;

    let bucket = regionMap.get(sec.region);
    if (!bucket) {
      bucket = {
        gaSum: 0,
        gaMax: 0,
        allLowSum: 0,
        uniqueHex: new Set<number>(),
        normScoreSum: 0,
        sectorCount: 0,
      };
      regionMap.set(sec.region, bucket);
    }
    bucket.gaSum += gaSim;
    if (gaSim > bucket.gaMax) bucket.gaMax = gaSim;
    bucket.allLowSum += allSim;
    for (const h of uniqueGaSets[s]) bucket.uniqueHex.add(h);
    bucket.normScoreSum += regionalEquivScore;
    bucket.sectorCount += 1;
  }

  const byRegion: RegionalSynopticObservation[] = [];
  for (const [regionKey, b] of regionMap.entries()) {
    const rawMeanScore = b.normScoreSum / Math.max(1, b.sectorCount);
    const congestionIndex = Number(Math.max(1, Math.min(99, rawMeanScore)).toFixed(2));
    byRegion.push({
      dateIso,
      hourUtc,
      regionKey,
      meanGaAircraft25nm: Number((b.gaSum / b.sectorCount).toFixed(2)),
      maxSectorGaAircraft25nm: Number(b.gaMax.toFixed(2)),
      meanAllLowAircraft25nm: Number((b.allLowSum / b.sectorCount).toFixed(2)),
      uniqueGaAircraft30m: b.uniqueHex.size,
      ukHighAltRef,
      congestionIndex,
    });
  }

  return { ukHighAltRef, byRegion };
}

async function harvestSingleDay(dateIso: string, entry: ReleaseTagEntry): Promise<RegionalSynopticObservation[]> {
  const { parts, totalSize } = await getReleaseParts(entry);
  const targets = await locateHeatmapFiles(parts, totalSize);
  if (targets.length === 0) {
    throw new Error(`No target synoptic heatmap files in ${entry.tag}`);
  }

  // Fetch the 6 synoptic .bin.ttf slices (3 at a time per day to keep memory low)
  const dayObs: RegionalSynopticObservation[] = [];
  for (let i = 0; i < targets.length; i += 3) {
    const batch = targets.slice(i, i + 3);
    const decodedBatch = await Promise.all(
      batch.map(async (t) => {
        const gzBuf = await vread(parts, t.offset, t.size);
        return decodeHeatmapHour(dateIso, t.hourUtc, gzBuf);
      })
    );
    for (const d of decodedBatch) {
      dayObs.push(...d.byRegion);
    }
  }
  return dayObs;
}

function selectStratifiedDates(allByDate: Record<string, ReleaseTagEntry>, perMonth = 4): string[] {
  const byMonth = new Map<string, string[]>();
  for (const d of Object.keys(allByDate).sort()) {
    if (d < '2023-03-01') continue;
    const ym = d.slice(0, 7);
    const list = byMonth.get(ym) ?? [];
    list.push(d);
    byMonth.set(ym, list);
  }

  const chosen: string[] = [];
  for (const [, dates] of Array.from(byMonth.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    const weekends = dates.filter((d) => {
      const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
      return dow === 0 || dow === 6;
    });
    const weekdays = dates.filter((d) => {
      const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
      return dow >= 1 && dow <= 5;
    });

    const pickEvenly = (arr: string[], k: number): string[] => {
      if (arr.length <= k) return arr;
      const out: string[] = [];
      for (let i = 0; i < k; i++) {
        const idx = Math.floor(((i + 0.5) * arr.length) / k);
        out.push(arr[idx]);
      }
      return out;
    };

    const nWknd = Math.ceil(perMonth / 2);
    const nWkdy = perMonth - nWknd;
    chosen.push(...pickEvenly(weekends, nWknd), ...pickEvenly(weekdays, nWkdy));
  }

  return Array.from(new Set(chosen)).sort();
}

function loadExistingObservationsByDate(csvPath: string): Map<string, RegionalSynopticObservation[]> {
  const byDate = new Map<string, RegionalSynopticObservation[]>();
  if (!fs.existsSync(csvPath)) return byDate;

  const content = fs.readFileSync(csvPath, 'utf8');
  const lines = content.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    // Format: date,hour_utc,"region",aircraft_25nm,max_sector_aircraft_25nm,all_low_alt_25nm,unique_ga_30m,uk_high_alt_ref,congestion_index,source
    const m = /^(\d{4}-\d{2}-\d{2}),(\d+),"?([^",]+)"?,([^,]+),([^,]+),([^,]+),([^,]+),([^,]+),([^,]+),/.exec(line);
    if (!m) continue;
    const obs: RegionalSynopticObservation = {
      dateIso: m[1],
      hourUtc: Number(m[2]),
      regionKey: m[3],
      meanGaAircraft25nm: Number(m[4]),
      maxSectorGaAircraft25nm: Number(m[5]),
      meanAllLowAircraft25nm: Number(m[6]),
      uniqueGaAircraft30m: Number(m[7]),
      ukHighAltRef: Number(m[8]),
      congestionIndex: Number(m[9]),
    };
    const arr = byDate.get(obs.dateIso) ?? [];
    arr.push(obs);
    byDate.set(obs.dateIso, arr);
  }
  return byDate;
}

function writeDatasetAtomically(
  outCsvPath: string,
  outMetaPath: string,
  obsByDate: Map<string, RegionalSynopticObservation[]>,
  skippedCount: number,
  samplingMode: string
): number {
  const allObs: RegionalSynopticObservation[] = [];
  for (const rows of obsByDate.values()) {
    allObs.push(...rows);
  }

  allObs.sort((a, b) =>
    a.dateIso < b.dateIso
      ? -1
      : a.dateIso > b.dateIso
      ? 1
      : a.hourUtc !== b.hourUtc
      ? a.hourUtc - b.hourUtc
      : a.regionKey.localeCompare(b.regionKey)
  );

  const header =
    'date,hour_utc,region,aircraft_25nm,max_sector_aircraft_25nm,all_low_alt_25nm,unique_ga_30m,uk_high_alt_ref,congestion_index,source';
  const lines = [header];
  for (const o of allObs) {
    lines.push(
      `${o.dateIso},${o.hourUtc},"${o.regionKey}",${o.meanGaAircraft25nm},${o.maxSectorGaAircraft25nm},${o.meanAllLowAircraft25nm},${o.uniqueGaAircraft30m},${o.ukHighAltRef},${o.congestionIndex},adsblol-readsb-uk-sub5000ft`
    );
  }

  const tmpCsv = `${outCsvPath}.tmp`;
  fs.writeFileSync(tmpCsv, lines.join('\n') + '\n', 'utf8');
  fs.renameSync(tmpCsv, outCsvPath);

  const meta = {
    datasetName: 'uk_adsb_empirical_2023_2026.csv',
    source: 'adsb.lol globe_history (2023–2026) readsb 10s radar heatmaps (ODbL)',
    samplingMode,
    generatedAtIso: new Date().toISOString(),
    daysHarvested: obsByDate.size,
    daysSkipped: skippedCount,
    totalRegionHourObservations: allObs.length,
    dateRangeStart: allObs[0]?.dateIso ?? '',
    dateRangeEnd: allObs[allObs.length - 1]?.dateIso ?? '',
    synopticHoursUtc: [6, 9, 12, 15, 18, 21],
    altitudeFilter: '25 ft – 5,000 ft AMSL airborne (excludes on-ground -123 and >=20,000 ft IFR cruise)',
    speedFilter: '<= 165 kt groundspeed for GA/VFR congestion_index (excludes high-speed commercial jet ILS)',
  };
  const tmpMeta = `${outMetaPath}.tmp`;
  fs.writeFileSync(tmpMeta, JSON.stringify(meta, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpMeta, outMetaPath);

  return allObs.length;
}

async function main() {
  const args = process.argv.slice(2);
  const isSmoke = args.includes('--smoke');
  const isAll = args.includes('--all');
  const isForce = args.includes('--force');
  const refreshIndex = args.includes('--refresh-index');

  const allByDate = await loadOrFetchReleaseIndex(refreshIndex);

  if (isSmoke) {
    const smokeDates = ['2023-07-15', '2024-07-13', '2025-07-12', '2026-07-11'].filter((d) => allByDate[d]);
    console.log('Running 4-year July Saturday coverage check on:', smokeDates);
    for (const d of smokeDates) {
      const t0 = Date.now();
      const obs = await harvestSingleDay(d, allByDate[d]);
      const noon = obs.filter((o) => o.hourUtc === 12);
      const se = noon.find((o) => o.regionKey === 'South East & London');
      const mid = noon.find((o) => o.regionKey === 'Midlands & East');
      console.log(
        `${d} (${((Date.now() - t0) / 1000).toFixed(1)}s) | UK High-Alt >=20kft=${se?.ukHighAltRef} ac | SE GA_mean=${se?.meanGaAircraft25nm} ac (idx=${se?.congestionIndex}) | Midlands GA_mean=${mid?.meanGaAircraft25nm} ac (idx=${mid?.congestionIndex})`
      );
    }
    return;
  }

  const perMonthArg = args.find((a) => a.startsWith('--per-month='));
  const perMonth = perMonthArg ? Number(perMonthArg.split('=')[1]) : 4;
  const concArg = args.find((a) => a.startsWith('--concurrency='));
  const concurrency = concArg ? Math.max(1, Math.min(32, Number(concArg.split('=')[1]))) : 16;

  const targetDates = isAll
    ? Object.keys(allByDate)
        .filter((d) => d >= '2023-03-01')
        .sort()
    : selectStratifiedDates(allByDate, perMonth);

  const samplingMode = isAll
    ? 'full-daily-2023-2026'
    : `stratified-${perMonth}-per-month`;

  const outDir = path.join(PROJECT_ROOT, 'data');
  fs.mkdirSync(outDir, { recursive: true });
  const outCsvPath = path.join(outDir, 'uk_adsb_empirical_2023_2026.csv');
  const outMetaPath = path.join(outDir, 'uk_adsb_empirical_meta.json');

  const obsByDate = isForce ? new Map<string, RegionalSynopticObservation[]>() : loadExistingObservationsByDate(outCsvPath);
  const pendingDates = targetDates.filter((d) => {
    const existing = obsByDate.get(d);
    return !existing || existing.length < EXPECTED_SYNOPTIC_COUNT * 6;
  });

  console.log(
    `Target: ${targetDates.length} historical days (${samplingMode}) | Reusing ${targetDates.length - pendingDates.length} complete days | Fetching ${pendingDates.length} remaining days (concurrency=${concurrency})...`
  );

  let newlyCompleted = 0;
  let failed = 0;
  let cursorIdx = 0;
  const startedAt = Date.now();

  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, pendingDates.length)) }, async () => {
    while (true) {
      const myIdx = cursorIdx++;
      if (myIdx >= pendingDates.length) break;
      const dateIso = pendingDates[myIdx];
      try {
        const obs = await harvestSingleDay(dateIso, allByDate[dateIso]);
        obsByDate.set(dateIso, obs);
        newlyCompleted += 1;

        if (newlyCompleted % 25 === 0 || newlyCompleted + failed === pendingDates.length) {
          const elapsedSec = (Date.now() - startedAt) / 1000;
          const ratePerMin = ((newlyCompleted / Math.max(1, elapsedSec)) * 60).toFixed(1);
          const remaining = pendingDates.length - (newlyCompleted + failed);
          const etaMin = (remaining / Math.max(1, (newlyCompleted / Math.max(1, elapsedSec)) * 60)).toFixed(1);
          console.log(
            `[${obsByDate.size}/${targetDates.length} total | +${newlyCompleted}/${pendingDates.length} new | ${failed} skipped] ${elapsedSec.toFixed(0)}s elapsed (${ratePerMin} days/min, ETA ~${etaMin}m) — latest ${dateIso}`
          );
        }

        if (newlyCompleted % 50 === 0) {
          writeDatasetAtomically(outCsvPath, outMetaPath, obsByDate, failed, samplingMode);
        }
      } catch (err) {
        failed += 1;
        console.warn(`  [skip] ${dateIso}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  });

  await Promise.all(workers);

  const totalRows = writeDatasetAtomically(outCsvPath, outMetaPath, obsByDate, failed, samplingMode);
  console.log(
    `Done! Saved ${totalRows} empirical UK regional-hour ADS-B records across ${obsByDate.size} days (${failed} skipped) to ${outCsvPath}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
