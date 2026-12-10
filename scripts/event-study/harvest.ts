// Event study harvest: npx tsx scripts/event-study/harvest.ts [--plan]
// Reads adsb.lol heatmaps for each catalogue event day at the venues below, plus control days
// (same weekday +-1..3 weeks), and writes per-venue aircraft counts. About 300 days; ~10 min.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { loadOrFetchReleaseIndex, getReleaseParts, locateHeatmapFiles, vread } from './releaseTags.ts';
import { getAllAirspaceEvents } from '../../src/server/ukEventsService.ts';

// Venue coordinates (actual show/fly-in site, not nearest sector).
const VENUES: Record<string, { name: string; lat: number; lng: number; idPrefix: string[]; kind: string }> = {
  duxford: { name: 'Duxford', lat: 52.0908, lng: 0.1319, idPrefix: ['duxford-'], kind: 'airshow' },
  fairford: { name: 'RIAT Fairford', lat: 51.6822, lng: -1.79, idPrefix: ['riat-'], kind: 'airshow' },
  cosford: { name: 'RAF Cosford', lat: 52.64, lng: -2.3056, idPrefix: ['raf-cosford-'], kind: 'airshow' },
  farnborough: { name: 'Farnborough', lat: 51.2758, lng: -0.7763, idPrefix: ['farnborough-'], kind: 'airshow' },
  oldwarden: { name: 'Old Warden', lat: 52.0867, lng: -0.3197, idPrefix: ['shuttleworth-'], kind: 'airshow' },
  blackpool: { name: 'Blackpool', lat: 53.8175, lng: -3.0557, idPrefix: ['blackpool-'], kind: 'coastal airshow' },
  eastbourne: { name: 'Eastbourne', lat: 50.766, lng: 0.29, idPrefix: ['eastbourne-'], kind: 'coastal airshow' },
  southport: { name: 'Southport', lat: 53.65, lng: -3.01, idPrefix: ['southport-'], kind: 'coastal airshow' },
  clacton: { name: 'Clacton', lat: 51.788, lng: 1.155, idPrefix: ['clacton-'], kind: 'coastal airshow' },
  swansea: { name: 'Swansea Bay', lat: 51.615, lng: -3.96, idPrefix: ['swansea-'], kind: 'coastal airshow' },
  bournemouth: { name: 'Bournemouth', lat: 50.716, lng: -1.875, idPrefix: ['bournemouth-'], kind: 'coastal airshow' },
  silverstone: { name: 'Silverstone F1', lat: 52.0786, lng: -1.0169, idPrefix: ['silverstone-'], kind: 'heli event' },
  goodwood: { name: 'Goodwood', lat: 50.8597, lng: -0.7536, idPrefix: ['goodwood-'], kind: 'heli event' },
  glastonbury: { name: 'Glastonbury', lat: 51.154, lng: -2.587, idPrefix: ['glastonbury-'], kind: 'heli event' },
  popham: { name: 'Popham', lat: 51.1956, lng: -1.2361, idPrefix: ['popham-'], kind: 'fly-in' },
  sywell: { name: 'Sywell', lat: 52.3053, lng: -0.7931, idPrefix: ['sywell-'], kind: 'fly-in' },
  kemble: { name: 'Kemble', lat: 51.6681, lng: -2.0569, idPrefix: ['kemble-'], kind: 'fly-in' },
  compton: { name: 'Compton Abbas', lat: 50.9672, lng: -2.1536, idPrefix: ['compton-'], kind: 'fly-in' },
};
const ONLY = ['duxford','oldwarden','sywell','popham','compton','kemble','cosford','fairford','farnborough','glastonbury','silverstone'];
for (const k of Object.keys(VENUES)) if (!ONLY.includes(k)) delete VENUES[k];
const VKEYS = Object.keys(VENUES);

const addDays = (iso: string, d: number) => { const t = new Date(`${iso}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10); };

// Event days per venue, 2023-03 .. 2026-11.
const evDays: Record<string, Set<string>> = {};
const evLabel: Record<string, string> = {};
for (const ev of getAllAirspaceEvents()) {
  const v = VKEYS.find((k) => VENUES[k].idPrefix.some((p) => ev.id.startsWith(p)));
  if (!v) continue;
  for (let d = ev.startDateIso; d <= ev.endDateIso; d = addDays(d, 1)) {
    if (d < '2024-01-01' || d > '2026-11-30') continue;
    (evDays[v] ??= new Set()).add(d);
    evLabel[`${v}|${d}`] = ev.title;
  }
}
// Controls: same weekday ±1..3 weeks, not an event day at that venue.
const plan: Record<string, Set<string>> = {}; // date -> venues
const add = (d: string, v: string) => (plan[d] ??= new Set()).add(v);
for (const v of Object.keys(evDays)) for (const d of evDays[v]) {
  add(d, v);
  for (const w of [-3, -2, -1, 1, 2, 3]) { const c = addDays(d, 7 * w); if (!evDays[v].has(c) && c >= '2023-03-01' && c <= '2026-11-30') add(c, v); }
}
const dates = Object.keys(plan).sort();
console.log('event days', Object.values(evDays).reduce((s, x) => s + x.size, 0), 'unique dates to fetch', dates.length);
if (process.argv.includes('--plan')) process.exit(0);

const OUT = new URL('../../data/event_impact_study_counts.jsonl', import.meta.url).pathname;
const done = new Set(fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).date) : []);
const index = await loadOrFetchReleaseIndex();

function decode(gz: Buffer, venues: string[]) {
  const raw = zlib.gunzipSync(gz);
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const n = Math.floor(raw.byteLength / 16);
  const rs = dv.getUint32(0, true);
  const numSlices = rs >= 10 && rs <= 1000 ? rs : 180;
  const start = rs >= 10 && rs <= 1000 ? numSlices : 0;
  const acc = venues.map((v) => ({ v, rings: [3, 5, 10, 20].map(() => new Set<number>()), anHex: new Set<number>(), cos: Math.cos((VENUES[v].lat * Math.PI) / 180) }));
  for (let i = start; i < n; i++) {
    const b = i * 16;
    const lat = dv.getInt32(b + 4, true); if (lat < 49_850_000 || lat > 58_650_000) continue;
    const lon = dv.getInt32(b + 8, true); if (lon < -8_350_000 || lon > 2_100_000) continue;
    const alt = dv.getInt16(b + 12, true); if (alt < 1 || alt > 200) continue;
    const gs = dv.getInt16(b + 14, true); if (!(gs < 0 || gs <= 1650)) continue;
    const hex = dv.getUint32(b, true) & 0x00ffffff;
    const la = lat * 1e-6, lo = lon * 1e-6;
    for (const a of acc) {
      const dy = (la - VENUES[a.v].lat) * 60; if (dy < -50 || dy > 50) continue;
      const dx = (lo - VENUES[a.v].lng) * 60 * a.cos; const r2 = dx * dx + dy * dy;
      [3, 5, 10, 20].forEach((r, i) => { if (r2 <= r * r) a.rings[i].add(hex); });
      if (r2 >= 900 && r2 <= 2500) a.anHex.add(hex);
    }
  }
  return { numSlices, acc };
}

async function doDate(date: string) {
  const entry = index[date];
  if (!entry) return { date, error: 'no archive' };
  const { parts, totalSize } = await getReleaseParts(entry);
  const targets = await locateHeatmapFiles(parts, totalSize);
  const venues = [...plan[date]];
  const agg: Record<string, any> = {};
  for (const v of venues) agg[v] = { rings: [3, 5, 10, 20].map(() => new Set<number>()), anHex: new Set<number>() };
  for (let i = 0; i < targets.length; i += 3) {
    const res = await Promise.all(targets.slice(i, i + 3).map(async (t) => decode(await vread(parts, t.offset, t.size), venues)));
    for (const r of res) for (const a of r.acc) {
      const g = agg[a.v]; a.rings.forEach((st, i) => st.forEach((h) => g.rings[i].add(h))); a.anHex.forEach((h) => g.anHex.add(h));
    }
  }
  const out: any = { date, slots: targets.length, venues: {} };
  for (const v of venues) { const g = agg[v]; out.venues[v] = { r3: g.rings[0].size, r5: g.rings[1].size, r10: g.rings[2].size, r20: g.rings[3].size, anHex: g.anHex.size, event: evDays[v].has(date) }; }
  return out;
}

const todo = dates.filter((d) => !done.has(d));
const conc = Number(process.env.CONC ?? 6);
let k = 0; const t0 = Date.now();
await Promise.all(Array.from({ length: conc }, async () => {
  while (k < todo.length) {
    const d = todo[k++];
    try { const r = await doDate(d); fs.appendFileSync(OUT, JSON.stringify(r) + '\n'); }
    catch (e) { console.warn('fail', d, (e as Error).message); }
    if (k % 10 === 0) console.log(`${k}/${todo.length} ${(Date.now() - t0) / 1000 | 0}s`);
  }
}));
console.log('done');
