// Checks the CAA SkyWise parser against saved listing pages: npm run test:events
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyAlert,
  extractPlace,
  liveRecordsToAirspaceEvents,
  nearestSector,
  parseDateSpan,
  parseSkywiseListing,
} from '../src/server/liveEvents.ts';
import { getEventsForDateAndHour } from '../src/server/ukEventsService.ts';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const real = parseSkywiseListing(fs.readFileSync(path.join(dir, 'skywise-rat-2026-12-10.html'), 'utf8'));
const cases = parseSkywiseListing(fs.readFileSync(path.join(dir, 'skywise-rat-test-cases.html'), 'utf8'));
const byRef = (ref: string) => [...real, ...cases].find((a) => a.reference === ref)!;

// Listing: all 10 cards, expired ones included, entities decoded.
assert.equal(real.length, 10);
assert.equal(real[0].reference, 'SW2026/477');
assert.equal(real[0].publishedIso, '2026-12-07');
assert.match(real[0].title, /^Restricted Airspace \(Temporary\) for the Winter Solstice at Stonehenge, Wiltshire – 21-22 December 2026$/);
assert.ok(!byRef('SW2026/455').excerpt.includes('&nbsp;'));

// Classification.
assert.equal(classifyAlert(byRef('SW2026/455')), 'drone-only');
assert.equal(classifyAlert(byRef('SW2026/443')), 'drone-only');
assert.equal(classifyAlert(byRef('SW2026/470')), 'helicopter-corridor');
assert.equal(classifyAlert(byRef('SW2026/477')), 'ground-event');
assert.equal(classifyAlert(byRef('SW2026/306')), 'display');
assert.equal(classifyAlert(byRef('SW2026/157')), 'display');

// Dates.
const span = (ref: string) => {
  const a = byRef(ref);
  return parseDateSpan(a.title, a.publishedIso);
};
assert.deepEqual(span('SW2026/477'), { startDateIso: '2026-12-21', endDateIso: '2026-12-22' });
assert.deepEqual(span('SW2026/443'), { startDateIso: '2026-11-06', endDateIso: '2026-12-19' });
assert.deepEqual(span('SW2026/152'), { startDateIso: '2026-05-30', endDateIso: '2026-05-31' });
assert.deepEqual(span('SW2026/157'), { startDateIso: '2026-05-29', endDateIso: '2026-06-14' });
assert.deepEqual(span('SW2026/490'), { startDateIso: '2026-12-31', endDateIso: '2027-01-01' });
assert.equal(span('SW2026/178'), null);
assert.deepEqual(parseDateSpan('Tilbury on 16 and 17 November 2026', '2026-11-06'), { startDateIso: '2026-11-16', endDateIso: '2026-11-17' });
assert.deepEqual(parseDateSpan('Fly-in on 3 January', '2026-12-10'), { startDateIso: '2027-01-03', endDateIso: '2027-01-03' });

// Places.
const place = (ref: string) => extractPlace(byRef(ref), classifyAlert(byRef(ref)));
assert.equal(place('SW2026/477'), 'Stonehenge, Wiltshire');
assert.equal(place('SW2026/306'), 'Blackpool Seafront, Lancashire');
assert.equal(place('SW2026/148'), 'Ragley Hall, Warwickshire');
assert.equal(place('SW2026/152'), 'Torbay, Devon');
assert.equal(place('SW2026/157'), null); // multi-site Red Arrows notice
assert.equal(place('SW2026/470'), null); // helicopter route

// Sector matching: Stonehenge is ~16 km from Thruxton.
const near = nearestSector(51.1789, -1.8262);
assert.equal(near.sector.id, 'egho');
assert.ok(near.distanceKm < 20);

// Records -> forecast events.
const evs = liveRecordsToAirspaceEvents([
  {
    reference: 'SW2026/477', url: 'https://skywise.caa.co.uk/alerts/x/', title: byRef('SW2026/477').title, excerpt: '',
    publishedIso: '2026-12-07', kind: 'ground-event', startDateIso: '2026-12-21', endDateIso: '2026-12-22',
    place: 'Stonehenge, Wiltshire', lat: 51.1789, lng: -1.8262, sectorId: 'egho', sectorDistanceKm: 16.1,
    region: 'South & South West', applied: true,
  },
  {
    reference: 'SW2026/443', url: '', title: '', excerpt: '', publishedIso: '2026-11-02', kind: 'drone-only',
    startDateIso: '2026-11-06', endDateIso: '2026-12-19', place: null, lat: null, lng: null, sectorId: null,
    sectorDistanceKm: null, region: null, applied: false, skipReason: 'drone',
  },
]);
assert.equal(evs.length, 1);
assert.equal(evs[0].sectorId, 'egho');
assert.equal(evs[0].source, 'caa-skywise');
assert.equal(evs[0].title, 'Winter Solstice at Stonehenge, Wiltshire – 21-22 December 2026');

// The bundled snapshot feeds the forecast service (whatever it currently holds must be well-formed).
const snap = JSON.parse(fs.readFileSync(path.join(dir, '../../data/uk_live_events.json'), 'utf8'));
for (const r of snap.events.filter((e: any) => e.applied)) {
  const hits = getEventsForDateAndHour({ dateIso: r.startDateIso, hourUtc: 12 });
  assert.ok(hits.some((h) => h.source === 'caa-skywise' && h.sourceUrl === r.url), `live event ${r.reference} reaches the forecast`);
}

console.log('live events parser: all checks passed');
