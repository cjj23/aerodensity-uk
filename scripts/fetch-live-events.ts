// Refreshes data/uk_live_events.json from the CAA SkyWise RA(T) alerts (free, no key).
//
//   npm run events:fetch                      # live fetch
//   npm run events:fetch -- --fixture a.html  # parse saved listing pages instead (testing)
//
// Runs in the GitHub Pages workflow before each build, and daily on a schedule, so the site and the
// single-file HTML carry the latest notices. If SkyWise can't be reached the previous snapshot is
// kept (marked "stale") and the script still exits 0, so a feed outage never breaks a deploy.
//
// Place names are geocoded with Open-Meteo's free geocoding API (same provider as the weather) and
// cached in data/uk_live_events_geocache.json, so each place is looked up once.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UK_SECTORS, type UkSector } from '../src/shared/ukAirspace.ts';
import {
  SKYWISE_ALERTS_URL,
  classifyAlert,
  extractPlace,
  isRaT,
  nearestSector,
  parseDateSpan,
  parseSkywiseListing,
  type LiveEventRecord,
  type LiveEventsSnapshot,
  type SkywiseAlert,
} from '../src/server/liveEvents.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(__dirname, '../data/uk_live_events.json');
const GEOCACHE_PATH = path.resolve(__dirname, '../data/uk_live_events_geocache.json');
const MAX_PAGES = 5;
const KEEP_PAST_DAYS = 3;
const UA = 'AeroDensityUK-live-events/1.0 (+https://github.com/cjj23/aerodensity-uk)';

type GeoHit = { lat: number; lng: number; label: string } | null;

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDays(iso: string, d: number): string {
  const t = new Date(`${iso}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + d);
  return t.toISOString().slice(0, 10);
}

function readJson<T>(p: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html,application/json' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res.text();
}

async function loadAlerts(fixtures: string[]): Promise<SkywiseAlert[]> {
  if (fixtures.length > 0) return fixtures.flatMap((f) => parseSkywiseListing(fs.readFileSync(f, 'utf8')));
  const all: SkywiseAlert[] = [];
  const oldest = addDays(todayIso(), -150);
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `${SKYWISE_ALERTS_URL}?search=${encodeURIComponent('Restricted Airspace Temporary')}&category=all&type=all${page > 1 ? `&page_no=${page}` : ''}`;
    const alerts = parseSkywiseListing(await fetchText(url));
    if (alerts.length === 0) {
      if (page === 1) throw new Error('SkyWise listing parsed to zero alerts: page layout may have changed.');
      break;
    }
    all.push(...alerts);
    if (alerts.every((a) => a.publishedIso && a.publishedIso < oldest)) break;
  }
  return all;
}

/** Sector airfield names that appear in titles, e.g. "Duxford", "Sywell", "Shoreham". */
function gazetteerLookup(text: string): GeoHit {
  for (const s of UK_SECTORS) {
    if (s.category !== 'Airfield') continue;
    const names = [s.name.replace(/\s*\(.*\)\s*/, ''), ...(s.name.match(/\(([^)]+)\)/)?.slice(1) ?? [])]
      .flatMap((n) => n.split('/'))
      .map((n) => n.trim())
      .filter((n) => n.length >= 4);
    for (const n of names) {
      if (new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text)) {
        return { lat: s.lat, lng: s.lng, label: `${s.name} (sector ${s.icaoOrCode})` };
      }
    }
  }
  return null;
}

async function geocode(place: string, cache: Record<string, GeoHit>): Promise<GeoHit> {
  if (place in cache) return cache[place];
  const [name, ...qualifiers] = place.split(',').map((p) => p.trim()).filter(Boolean);
  const tryName = async (q: string, hint?: string): Promise<GeoHit> => {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=10&language=en&format=json&countryCode=GB`;
    const data = JSON.parse(await fetchText(url)) as { results?: Array<Record<string, any>> };
    const results = data.results ?? [];
    const hinted = hint
      ? results.find((r) => [r.admin1, r.admin2, r.admin3, r.admin4].some((a) => typeof a === 'string' && a.toLowerCase().includes(hint.toLowerCase())))
      : undefined;
    const r = hinted ?? results[0];
    return r ? { lat: r.latitude, lng: r.longitude, label: [r.name, r.admin2, r.admin1].filter(Boolean).join(', ') } : null;
  };
  let hit: GeoHit = null;
  try {
    // "Blackpool Seafront" -> "Blackpool", then fall back to the county.
    const shortName = name.replace(/\s+(?:Seafront|Sea Front|Promenade|Aerodrome|Airfield|Airport|Racecourse|Showground|Hall|Park|Castle|Beach|Pier)$/i, '');
    hit =
      (await tryName(name, qualifiers[0])) ??
      (shortName !== name ? await tryName(shortName, qualifiers[0]) : null) ??
      (qualifiers[0] ? await tryName(qualifiers[0]) : null);
  } catch (e) {
    console.warn(`  geocode failed for "${place}": ${(e as Error).message}`);
    return null; // don't cache failures
  }
  cache[place] = hit;
  return hit;
}

async function toRecord(alert: SkywiseAlert, geocache: Record<string, GeoHit>): Promise<LiveEventRecord> {
  const kind = classifyAlert(alert);
  const span = parseDateSpan(alert.title, alert.publishedIso) ?? parseDateSpan(alert.excerpt, alert.publishedIso);
  const place = extractPlace(alert, kind);
  const rec: LiveEventRecord = {
    reference: alert.reference,
    url: alert.url,
    title: alert.title,
    excerpt: alert.excerpt,
    publishedIso: alert.publishedIso,
    kind,
    startDateIso: span?.startDateIso ?? null,
    endDateIso: span?.endDateIso ?? null,
    place,
    lat: null,
    lng: null,
    sectorId: null,
    sectorDistanceKm: null,
    region: null,
    applied: false,
  };
  if (kind === 'drone-only') return { ...rec, skipReason: 'Drone-only restriction: no effect on crewed GA traffic.' };
  if (!span) return { ...rec, skipReason: 'No specific dates in the notice (e.g. a season-long notice).' };

  let geo = gazetteerLookup(`${alert.title} ${alert.excerpt}`);
  if (!geo && place) geo = await geocode(place, geocache);
  if (!geo) {
    return {
      ...rec,
      skipReason:
        kind === 'helicopter-corridor'
          ? 'Helicopter route with no single location; brief and narrow, so not applied.'
          : 'Could not place it on the map (multi-site or unrecognised location).',
    };
  }
  const { sector, distanceKm } = nearestSector(geo.lat, geo.lng);
  return {
    ...rec,
    lat: Number(geo.lat.toFixed(4)),
    lng: Number(geo.lng.toFixed(4)),
    sectorId: sector.id,
    sectorDistanceKm: distanceKm,
    region: sector.region as UkSector['region'],
    applied: true,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const fixtures: string[] = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === '--fixture' && argv[i + 1]) fixtures.push(argv[++i]);

  const previous = readJson<LiveEventsSnapshot | null>(OUT_PATH, null);
  const geocache = readJson<Record<string, GeoHit>>(GEOCACHE_PATH, {});
  const cutoff = addDays(todayIso(), -KEEP_PAST_DAYS);

  let alerts: SkywiseAlert[];
  try {
    alerts = (await loadAlerts(fixtures)).filter(isRaT);
  } catch (e) {
    console.warn(`SkyWise fetch failed, keeping previous snapshot: ${(e as Error).message}`);
    if (previous) {
      fs.writeFileSync(OUT_PATH, JSON.stringify({ ...previous, status: previous.fetchedAtIso ? 'stale' : previous.status }, null, 2) + '\n');
    }
    return;
  }

  const records: LiveEventRecord[] = [];
  for (const a of alerts) records.push(await toRecord(a, geocache));

  // Keep earlier-fetched notices that have dropped off the pages we read but haven't happened yet.
  const seen = new Set(records.map((r) => r.reference));
  for (const r of previous?.events ?? []) if (!seen.has(r.reference)) records.push(r);

  const kept = records
    .filter((r) => !r.endDateIso || r.endDateIso >= cutoff)
    .filter((r) => r.endDateIso !== null || r.publishedIso >= addDays(todayIso(), -60))
    .sort((a, b) => (a.startDateIso ?? a.publishedIso).localeCompare(b.startDateIso ?? b.publishedIso));

  const snapshot: LiveEventsSnapshot = {
    source: 'CAA SkyWise RA(T) alerts',
    sourceUrl: SKYWISE_ALERTS_URL,
    fetchedAtIso: fixtures.length ? previous?.fetchedAtIso ?? null : new Date().toISOString(),
    status: fixtures.length ? previous?.status ?? 'never-fetched' : 'ok',
    note: fixtures.length ? `Parsed from saved pages: ${fixtures.map((f) => path.basename(f)).join(', ')}` : undefined,
    events: kept,
  };
  fs.writeFileSync(OUT_PATH, JSON.stringify(snapshot, null, 2) + '\n');
  fs.writeFileSync(GEOCACHE_PATH, JSON.stringify(geocache, null, 2) + '\n');

  const applied = kept.filter((r) => r.applied);
  console.log(`Live events: ${alerts.length} RA(T) alerts read, ${kept.length} current or upcoming, ${applied.length} applied.`);
  for (const r of kept) {
    console.log(
      `  ${r.applied ? 'APPLY' : 'skip '} ${r.reference} ${r.startDateIso ?? '?'}..${r.endDateIso ?? '?'} ${r.kind}` +
        (r.applied ? ` -> ${r.sectorId} (${r.sectorDistanceKm} km)` : ` (${r.skipReason})`) +
        ` | ${r.title}`
    );
  }
}

main().catch((e) => {
  // Never fail the build over the live feed.
  console.warn(`Live events refresh skipped: ${(e as Error).message}`);
});
