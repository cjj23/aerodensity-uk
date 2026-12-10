// Copied from scripts/fetch-real-uk-adsb.ts (tar/heatmap reading), set to the hourly 09-17Z slots.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { UK_SECTORS } from '../../src/shared/ukAirspace.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));


// Matches Open-Meteo 5-year archive synoptic hours: 06, 09, 12, 15, 18, 21 UTC
const TARGET_HEATMAP_FILES: Record<string, number> = {};
for (const h of [9, 10, 11, 12, 13, 14, 15, 16, 17]) TARGET_HEATMAP_FILES[`./heatmap/${h * 2}.bin.ttf`] = h;
const EXPECTED_SYNOPTIC_COUNT = Object.keys(TARGET_HEATMAP_FILES).length;

const ADSBLOL_REPOS = [
  'adsblol/globe_history_2023',
  'adsblol/globe_history_2024',
  'adsblol/globe_history_2025',
  'adsblol/globe_history_2026',
] as const;

const RELEASE_INDEX_CACHE_PATH = '/tmp/aerodensity_event_study_releases.json';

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

const GH_TOKEN = process.env.STUDY_GH_TOKEN ?? '';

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


export { loadOrFetchReleaseIndex, getReleaseParts, locateHeatmapFiles, vread };
export type { ReleaseTagEntry };
