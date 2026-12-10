// Live UK airspace events from the CAA's SkyWise alerts service.
//
// SkyWise (https://skywise.caa.co.uk/alerts/) announces every Restricted Area (Temporary), RA(T),
// a few days to weeks ahead: airshows, Red Arrows displays, royal helicopter flights, major public
// events. It is free and needs no key. Its listing pages carry the title, a short excerpt, the
// SW reference and the published date; full details sit in NOTAMs and AICs, which are not
// freely available as a feed.
//
// This module holds the pure parsing / classification / sector-matching logic, so it is shared by
// scripts/fetch-live-events.ts (which runs at build time, e.g. in the GitHub Pages workflow) and the
// forecast service (which reads the snapshot that script writes to data/uk_live_events.json).

import { UK_SECTORS, type AirspaceEventInfo, type AirspaceEventType, type UkSector } from '../shared/ukAirspace.ts';

export const SKYWISE_ALERTS_URL = 'https://skywise.caa.co.uk/alerts/';

export interface SkywiseAlert {
  reference: string; // e.g. SW2026/477
  publishedIso: string; // e.g. 2026-12-07
  title: string;
  url: string;
  excerpt: string;
}

export type LiveEventKind = 'display' | 'helicopter-corridor' | 'ground-event' | 'drone-only';

/** One RA(T) taken from the live feed, as stored in data/uk_live_events.json. */
export interface LiveEventRecord {
  reference: string;
  url: string;
  title: string;
  excerpt: string;
  publishedIso: string;
  kind: LiveEventKind;
  startDateIso: string | null;
  endDateIso: string | null;
  place: string | null;
  lat: number | null;
  lng: number | null;
  sectorId: string | null;
  sectorDistanceKm: number | null;
  region: UkSector['region'] | null;
  /** Whether the forecast uses it; when false, `skipReason` says why. */
  applied: boolean;
  skipReason?: string;
}

export interface LiveEventsSnapshot {
  source: string;
  sourceUrl: string;
  fetchedAtIso: string | null;
  /** 'ok' when the last fetch worked; otherwise the bundled snapshot is older than the build. */
  status: 'ok' | 'stale' | 'never-fetched';
  note?: string;
  events: LiveEventRecord[];
}

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/&hellip;/g, '…');
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** Parses one SkyWise alerts listing page (HTML) into alerts. */
export function parseSkywiseListing(html: string): SkywiseAlert[] {
  const out: SkywiseAlert[] = [];
  const chunks = html.split(/<div class="card-wide-meta(?:\s[^"]*)?">/).slice(1);
  for (const chunk of chunks) {
    const link = chunk.match(/<a[^>]*class="card-wide-meta__main-link"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!link) continue;
    const ref = chunk.match(/card-wide-meta__reference-number"[^>]*>([\s\S]*?)<\/p>/);
    const date = chunk.match(/<time[^>]*datetime="(\d{4}-\d{2}-\d{2})"/);
    const excerpt = chunk.match(/card-wide-meta__excerpt"[^>]*>([\s\S]*?)<\/p>/);
    out.push({
      url: decodeEntities(link[1]),
      title: stripTags(link[2]),
      reference: ref ? stripTags(ref[1]) : '',
      publishedIso: date ? date[1] : '',
      excerpt: excerpt ? stripTags(excerpt[1]).replace(/\s*\[…\]\s*$/, '') : '',
    });
  }
  return out;
}

export function isRaT(alert: SkywiseAlert): boolean {
  return /restricted airspace \(temporary\)|\bRA\(T\)/i.test(alert.title);
}

export function classifyAlert(alert: SkywiseAlert): LiveEventKind {
  const t = `${alert.title} ${alert.excerpt}`;
  if (/drone only|for drones? and remotely piloted aircraft systems only|drone and remotely piloted aircraft systems only|DRONE ONLY/i.test(t)) {
    return 'drone-only';
  }
  if (/air ?show|air display|flying display|display team|red arrows|air festival|airshow|fly-?past|flypast|air day/i.test(t)) {
    return 'display';
  }
  if (/helicopter flight|corridor between/i.test(alert.title)) return 'helicopter-corridor';
  return 'ground-event';
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Finds the date span in an alert title (falling back to its excerpt). Handles
 * "21-22 December 2026", "16 and 17 November 2026", "06 November – 19 December 2026",
 * "on 01 December 2026" and "29 May – 14 June 2026". Returns null when no day is named
 * (e.g. "2026 Duxford Air Show Season").
 */
export function parseDateSpan(text: string, publishedIso: string): { startDateIso: string; endDateIso: string } | null {
  const re = /(\d{1,2})(?:st|nd|rd|th)?(?:\s*(?:-|–|—|to|and|&)\s*(\d{1,2})(?:st|nd|rd|th)?)?\s+(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\b,?(?:\s+(\d{4}))?/gi;
  const hits: Array<{ d1: number; d2: number | null; m: number; y: number | null }> = [];
  for (const m of text.matchAll(re)) {
    hits.push({ d1: Number(m[1]), d2: m[2] ? Number(m[2]) : null, m: MONTHS[m[3].toLowerCase()], y: m[4] ? Number(m[4]) : null });
  }
  if (hits.length === 0) return null;

  const pubYear = Number(publishedIso.slice(0, 4)) || new Date().getUTCFullYear();
  const pubMonth = Number(publishedIso.slice(5, 7)) || 1;
  // Year-less dates take the year written after them, else the published year (rolling into next year
  // when the month is well before the publish month, e.g. a January event published in December).
  const dates: string[] = [];
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    let y = h.y ?? hits.slice(i + 1).find((x) => x.y !== null)?.y ?? null;
    if (y === null) y = h.m + 2 < pubMonth ? pubYear + 1 : pubYear;
    dates.push(`${y}-${pad2(h.m)}-${pad2(h.d1)}`);
    if (h.d2 !== null) dates.push(`${y}-${pad2(h.m)}-${pad2(h.d2)}`);
  }
  const valid = dates.filter((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`))).sort();
  if (valid.length === 0) return null;
  return { startDateIso: valid[0], endDateIso: valid[valid.length - 1] };
}

/**
 * Pulls the most likely place name out of an RA(T) title, e.g.
 * "… for the Winter Solstice at Stonehenge, Wiltshire – 21-22 December 2026" -> "Stonehenge, Wiltshire",
 * "Restricted Airspace (Temporary) – Preston, Lancashire, 16 November 2026 – DRONE ONLY" -> "Preston, Lancashire",
 * "… for Blackpool Airshow, on the Seafront 08-09 August 2026" -> "Blackpool".
 * Returns null for routes and multi-site notices that have no single place.
 */
const PLACE = String.raw`[A-Z][\w'’.-]*(?:\s+(?:upon|on|in|under|by|le|de)?\s*[A-Z][\w'’.-]*)*`;
const EVENT_SUFFIX = /\s+(?:International\s+)?(?:Air\s*Show|Airshow|Air Festival|Air Display|Air Day|Festival|Show|Season|Fireworks|Flypast|Celebrations?|Parade|Event)\b.*$/i;

function cleanPlace(p: string): string | null {
  const out = p.replace(/^(?:the)\s+/i, '').replace(EVENT_SUFFIX, '').replace(/[.,;:]+$/, '').replace(/\s+/g, ' ').trim();
  return out.length >= 3 ? out : null;
}

/**
 * Pulls the most likely place name out of an RA(T) notice, e.g.
 * "… in the vicinity of Stonehenge, Wiltshire for the Winter Solstice" -> "Stonehenge, Wiltshire",
 * "Restricted Airspace (Temporary) – Preston, Lancashire, 16 November 2026 – DRONE ONLY" -> "Preston, Lancashire",
 * "… for Blackpool Airshow, on the Seafront 08-09 August 2026" -> "Blackpool".
 * The excerpt is tried first because it usually says "in the vicinity of <Place>, <County>".
 * Returns null for routes and multi-site notices that have no single place.
 */
export function extractPlace(alert: SkywiseAlert, kind: LiveEventKind): string | null {
  if (kind === 'helicopter-corridor') return null;
  const all = `${alert.title} ${alert.excerpt}`;
  if (/display team sites|various (?:locations|sites)|multiple (?:locations|sites)/i.test(all)) return null;

  const withCounty = new RegExp(String.raw`\b(?:vicinity of|at|in|over|near)\s+(${PLACE},\s*${PLACE})`);
  const ex = alert.excerpt.match(withCounty);
  if (ex) return cleanPlace(ex[1]);

  let t = alert.title.replace(/^Restricted Airspace \(Temporary\)\s*/i, '').replace(/\s*[–—-]\s*DRONE ONLY\s*$/i, '');
  // Remove date phrases and bare years.
  t = t.replace(/\b(?:on|between|from)?\s*\d{1,2}(?:st|nd|rd|th)?(?:\s*(?:-|–|—|to|and|&)\s*\d{1,2})?\s+[A-Z][a-z]+(?:\s+\d{4})?/g, ' ');
  t = t.replace(/\b\d{4}\b/g, ' ');
  const tryRe = (re: RegExp) => {
    const m = t.match(re);
    return m ? cleanPlace(m[1]) : null;
  };
  return (
    tryRe(new RegExp(String.raw`\b(?:at|in|over|near|vicinity of)\s+(${PLACE}(?:,\s*${PLACE})?)`)) ??
    tryRe(new RegExp(String.raw`^\s*[–—-]\s*(?:for\s+(?:the\s+)?)?(${PLACE}(?:,\s*${PLACE})?)`)) ??
    tryRe(new RegExp(String.raw`\bfor (?:the )?(${PLACE})`)) ??
    tryRe(new RegExp(String.raw`\b(?:vicinity of|at|in|over|near)\s+(${PLACE})`, 'i'))
  );
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

/** Nearest forecast sector to a point. */
export function nearestSector(lat: number, lng: number): { sector: UkSector; distanceKm: number } {
  let best = UK_SECTORS[0];
  let bestKm = Infinity;
  for (const s of UK_SECTORS) {
    const km = haversineKm(lat, lng, s.lat, s.lng);
    if (km < bestKm) {
      best = s;
      bestKm = km;
    }
  }
  return { sector: best, distanceKm: Number(bestKm.toFixed(1)) };
}

/** Events further than this from every sector still count regionally but give no local sector bump. */
export const LOCAL_SECTOR_RADIUS_KM = 45;

/**
 * Type and hours for live events. The traffic effect itself comes from the measured lifts in
 * eventImpact.ts (displays use the airshow figure; other kinds are unmeasured and get none);
 * `delta` only fills the legacy congestionDeltaPts field.
 */
const KIND_EFFECT: Record<Exclude<LiveEventKind, 'drone-only'>, { type: AirspaceEventType; delta: number; weight: number; startHourUtc: number; endHourUtc: number }> = {
  display: { type: 'Airshow', delta: 18, weight: 0.6, startHourUtc: 10, endHourUtc: 17 },
  'ground-event': { type: 'RA(T) NOTAM', delta: 6, weight: 0.3, startHourUtc: 8, endHourUtc: 18 },
  'helicopter-corridor': { type: 'RA(T) NOTAM', delta: 5, weight: 0.2, startHourUtc: 8, endHourUtc: 18 },
};

/** Turns stored live records into forecast events. Records not applied are left out. */
export function liveRecordsToAirspaceEvents(records: LiveEventRecord[]): AirspaceEventInfo[] {
  const out: AirspaceEventInfo[] = [];
  for (const r of records) {
    if (!r.applied || r.kind === 'drone-only' || !r.startDateIso || !r.endDateIso || !r.region) continue;
    const fx = KIND_EFFECT[r.kind];
    const sector = r.sectorId ? UK_SECTORS.find((s) => s.id === r.sectorId) : undefined;
    const local = sector && (r.sectorDistanceKm ?? Infinity) <= LOCAL_SECTOR_RADIUS_KM;
    out.push({
      id: `live-${r.reference.replace(/[^\w]/g, '-').toLowerCase() || r.url}`,
      title: r.title.replace(/^Restricted Airspace \(Temporary\)\s*(?:[–—-]\s*|for\s+(?:the\s+)?)?/i, '').trim() || r.title,
      type: fx.type,
      region: r.region,
      sectorId: local ? sector!.id : undefined,
      icaoOrCode: local ? sector!.icaoOrCode : undefined,
      startDateIso: r.startDateIso,
      endDateIso: r.endDateIso,
      startHourUtc: fx.startHourUtc,
      endHourUtc: fx.endHourUtc,
      notamRef: `CAA SkyWise ${r.reference} · RA(T)`,
      congestionDeltaPts: fx.delta,
      regionalWeight: fx.weight,
      summary:
        `Live from CAA SkyWise (${r.reference}, published ${r.publishedIso}). ${r.excerpt}`.trim() +
        (local ? '' : ' Not close to a forecast sector, so it only nudges the regional picture.'),
      source: 'caa-skywise',
      sourceUrl: r.url,
    });
  }
  return out;
}

export function emptyLiveSnapshot(): LiveEventsSnapshot {
  return { source: 'CAA SkyWise RA(T) alerts', sourceUrl: SKYWISE_ALERTS_URL, fetchedAtIso: null, status: 'never-fetched', events: [] };
}
