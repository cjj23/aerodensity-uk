// Plain-English traffic outlook for the forecast day, built in the browser from
// the forecast and weather the model already returned. No AI call, so it works
// in the GitHub Pages and offline single-file builds too.
//
// Wording rules (keep claims in line with what the model actually does):
// - Traffic levels come from the forecast index (0-100) and its density labels.
// - Weather words come from the Open-Meteo hourly values used by the model.
// - The altitude split is NOT learned from data: forecastModel.ts derives the
//   three bands from the all-levels score with hand-set multipliers gated on
//   cloud base. So band wording says "most likely" and the UI carries a caveat.

import type {
  AirspaceEventInfo,
  CalendarDayStatus,
  ForecastPolicyMode,
  HourlyWeatherSnapshot,
  SectorHourForecast,
  UkSector,
} from '../shared/ukAirspace';

export type RegionName = UkSector['region'];

export const REGION_ORDER: RegionName[] = [
  'South East & London',
  'South & South West',
  'Midlands & East',
  'North & Wales',
  'Scotland',
  'Northern Ireland',
];

export interface RegionOutlook {
  region: RegionName;
  level: 'Low' | 'Moderate' | 'High' | 'Severe';
  peakMeanScore: number;
  text: string;
}

export interface TrafficOutlook {
  headline: string;
  windowLabel: string;
  regions: RegionOutlook[];
  caveat: string;
}

export interface TrafficOutlookInput {
  sectors: UkSector[];
  sectorForecasts: Record<string, SectorHourForecast[]>;
  targetDateIso: string;
  targetDayName: string;
  isTargetWeekend: boolean;
  calendarStatus: CalendarDayStatus;
  activeTargetDateEvents: AirspaceEventInfo[];
  policyMode: ForecastPolicyMode;
}

const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round100 = (n: number) => Math.round(n / 100) * 100;

function levelFor(score: number): RegionOutlook['level'] {
  if (score >= 76) return 'Severe';
  if (score >= 52) return 'High';
  if (score >= 28) return 'Moderate';
  return 'Low';
}

const LEVEL_WORDS: Record<RegionOutlook['level'], string> = {
  Low: 'light',
  Moderate: 'moderate',
  High: 'busy',
  Severe: 'very busy',
};

function listJoin(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Hours (UTC) the model treats as daylight for most sectors, clamped to 06-20. */
function daylightHours(sectors: UkSector[], fc: Record<string, SectorHourForecast[]>): number[] {
  const hours: number[] = [];
  for (let h = 6; h <= 20; h++) {
    let day = 0;
    let n = 0;
    for (const s of sectors) {
      const e = fc[s.id]?.[h];
      if (!e) continue;
      n++;
      if (e.weather.isDay) day++;
    }
    if (n && day / n >= 0.5) hours.push(h);
  }
  return hours.length ? hours : [9, 10, 11, 12, 13, 14, 15];
}

interface SkyRead {
  phrase: string;
  goodVfr: boolean;
  poorVfr: boolean;
  cloudBaseFt: number;
}

/** Describe the daylight weather for a set of hourly snapshots. */
function readSky(ws: HourlyWeatherSnapshot[]): SkyRead {
  const precip = mean(ws.map((w) => w.precipMm));
  const wetShare = ws.filter((w) => w.precipMm > 0.3).length / Math.max(1, ws.length);
  const totalCloud = mean(ws.map((w) => w.totalCloudPct));
  const lowCloud = mean(ws.map((w) => w.lowCloudPct));
  const base = median(ws.map((w) => w.cloudBaseFt));
  const maxGust = Math.max(...ws.map((w) => w.gustKt));
  const meanWind = mean(ws.map((w) => w.windKt));
  const minVis = Math.min(...ws.map((w) => w.visibilityKm));

  let sky: string;
  if (precip >= 0.8 || wetShare >= 0.5) sky = 'wet, with rain for much of the day';
  else if (wetShare >= 0.15) sky = 'showery';
  else if (totalCloud < 25) sky = 'sunny with clear skies';
  else if (totalCloud < 55) sky = 'mostly sunny';
  else if (totalCloud < 85 && lowCloud < 40) sky = 'bright with sunny spells';
  else if (lowCloud >= 60) sky = 'grey with low cloud';
  else sky = 'cloudy';

  const extras: string[] = [];
  // A base of 3,800 ft or more usually means no meaningful low cloud in the model's input.
  if (base < 3800 && lowCloud >= 25) extras.push(`a cloud base around ${round100(base).toLocaleString()} ft`);
  else if (totalCloud >= 55) extras.push('the cloud mostly high');

  if (maxGust >= 22) extras.push(`gusts up to ${Math.round(maxGust)} kt`);
  else if (meanWind <= 12) extras.push('light winds');

  if (minVis < 5) extras.push(`visibility down to ${minVis.toFixed(0)} km in places`);

  const phrase = extras.length ? `${sky}, with ${listJoin(extras)}` : sky;

  const poorVfr = base < 1500 || precip >= 0.8 || wetShare >= 0.5 || maxGust >= 28 || minVis < 5;
  const goodVfr = !poorVfr && base >= 3000 && wetShare < 0.15 && maxGust < 22;

  return { phrase, goodVfr, poorVfr, cloudBaseFt: base };
}

/** Where in the < 5,000 ft column traffic most likely sits, following the model's cloud-base gates. */
function altitudeHint(cloudBaseFt: number, hasGlidingSite: boolean, level: RegionOutlook['level']): string {
  if (level === 'Low') {
    return cloudBaseFt >= 3200
      ? 'What traffic there is could be anywhere up to 5,000 ft.'
      : cloudBaseFt >= 1800
        ? 'What traffic there is will most likely be below 3,000 ft, under the cloud.'
        : 'What traffic there is will most likely stay below 1,500 ft.';
  }
  if (cloudBaseFt >= 3200) {
    return hasGlidingSite
      ? 'With a high cloud base, expect cross-country traffic and gliders up to 3,000–5,000 ft as well as the usual circuit traffic.'
      : 'With a high cloud base, expect traffic spread up to 3,000–5,000 ft, with plenty of cross-country flying around 2,000–3,000 ft.';
  }
  if (cloudBaseFt >= 1800) {
    return 'With cloud around 2,000–3,000 ft, most transit traffic is likely at 1,500–3,000 ft, squeezed under the cloud, with little above 3,000 ft.';
  }
  return 'With a low cloud base, what flying there is is likely to stay below 1,500 ft, mainly circuits and local flights close to airfields.';
}

function regionText(
  region: RegionName,
  sectors: UkSector[],
  fc: Record<string, SectorHourForecast[]>,
  hours: number[],
  events: AirspaceEventInfo[],
): RegionOutlook {
  const entries = sectors.flatMap((s) => hours.map((h) => fc[s.id]?.[h]).filter(Boolean) as SectorHourForecast[]);
  const sky = readSky(entries.map((e) => e.weather));

  // Regional mean index per hour, to find the peak window.
  const hourly = hours.map((h) => ({
    h,
    score: mean(sectors.map((s) => fc[s.id]?.[h]?.bands.all.congestionScore ?? 0)),
  }));
  const peak = hourly.reduce((a, b) => (b.score > a.score ? b : a), hourly[0]);
  const nearPeak = hourly.filter((x) => x.score >= peak.score - 3).map((x) => x.h);
  const peakFrom = Math.min(...nearPeak);
  const peakTo = Math.max(...nearPeak) + 1;
  const level = levelFor(peak.score);
  const levelWord = LEVEL_WORDS[level];

  // Busiest single site in the region.
  let busiest = { name: '', score: -1, h: 0 };
  for (const s of sectors) {
    for (const h of hours) {
      const sc = fc[s.id]?.[h]?.bands.all.congestionScore ?? 0;
      if (sc > busiest.score) busiest = { name: s.name, score: sc, h };
    }
  }

  const sentences: string[] = [];
  const conditions = `It looks ${sky.phrase}`;
  if (sky.goodVfr && (level === 'High' || level === 'Severe')) {
    sentences.push(`${conditions}, so expect ${levelWord} GA traffic.`);
  } else if (sky.goodVfr) {
    sentences.push(`${conditions}. That suits VFR flying, but the model still expects only ${levelWord} traffic here.`);
  } else if (sky.poorVfr && (level === 'Low' || level === 'Moderate')) {
    sentences.push(`${conditions}, so expect ${levelWord} GA traffic, with many pilots likely to stay on the ground.`);
  } else if (sky.poorVfr) {
    sentences.push(
      `${conditions}. Despite that, the model still expects ${levelWord} traffic, so expect it to be concentrated where the weather allows.`,
    );
  } else {
    sentences.push(`${conditions}. Conditions are workable for VFR, and the model expects ${levelWord} GA traffic.`);
  }

  sentences.push(
    peakTo - peakFrom >= 2
      ? `Traffic should be heaviest between about ${hh(peakFrom)} and ${hh(peakTo)} UTC.`
      : `Traffic should peak around ${hh(peakFrom)} UTC.`,
  );

  if (busiest.score >= 28) {
    sentences.push(`Busiest spot: ${busiest.name} (index ${busiest.score}/100 at ${hh(busiest.h)} UTC).`);
  }

  const gliding = sectors.some(
    (s) => s.glidingAffinity >= 0.7 && hours.some((h) => fc[s.id]?.[h]?.topDrivers.some((d) => /gliding/i.test(d))),
  );
  sentences.push(altitudeHint(sky.cloudBaseFt, gliding, level));
  if (gliding) {
    const names = sectors
      .filter(
        (s) => s.glidingAffinity >= 0.7 && hours.some((h) => fc[s.id]?.[h]?.topDrivers.some((d) => /gliding/i.test(d))),
      )
      .map((s) => s.name);
    sentences.push(`Soaring conditions look favourable around ${listJoin(names)}, so watch for gliders.`);
  }

  // Sites where the weather is worse than the regional picture.
  const marginal = sectors.filter((s) => {
    const cats = hours.map((h) => fc[s.id]?.[h]?.flightCategory);
    return cats.filter((c) => c && c !== 'VMC').length / Math.max(1, cats.length) >= 0.5;
  });
  if (marginal.length && marginal.length < sectors.length) {
    sentences.push(
      `Expect poorer weather (marginal VFR or IMC for much of the day) around ${listJoin(marginal.map((s) => s.name))}, with less flying there.`,
    );
  }

  const regionEvents = events.filter((e) => e.region === region);
  if (regionEvents.length) {
    sentences.push(
      `Also in the forecast: ${listJoin(
        regionEvents.map((e) => `${e.title} (${e.type}, ${hh(e.startHourUtc)}–${hh(Math.min(24, e.endHourUtc))} UTC)`),
      )}.`,
    );
  }

  return { region, level, peakMeanScore: Math.round(peak.score), text: sentences.join(' ') };
}

export function buildTrafficOutlook(input: TrafficOutlookInput): TrafficOutlook {
  const { sectors, sectorForecasts: fc } = input;
  const hours = daylightHours(sectors, fc);

  const regions: RegionOutlook[] = [];
  for (const region of REGION_ORDER) {
    const rs = sectors.filter((s) => s.region === region);
    if (!rs.length) continue;
    regions.push(regionText(region, rs, fc, hours, input.activeTargetDateEvents));
  }

  const date = new Date(`${input.targetDateIso}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
  const ranked = [...regions].sort((a, b) => b.peakMeanScore - a.peakMeanScore);
  const parts: string[] = [];
  const cal = input.calendarStatus;
  const dayType = cal.isBankHoliday
    ? `${cal.bankHolidayName ?? 'a bank holiday'}`
    : cal.isFestiveShutdown
      ? 'the festive period, when many airfields and clubs are closed'
      : input.isTargetWeekend
        ? 'a weekend day'
        : 'a weekday';
  parts.push(
    `${input.targetDayName} ${date} is ${dayType}${cal.isSchoolHoliday && !cal.isBankHoliday ? `, in the ${cal.schoolHolidayName ?? 'school holidays'}` : ''}.`,
  );
  if (ranked.length >= 2) {
    parts.push(
      `GA traffic below 5,000 ft is expected to be busiest in ${ranked[0].region} (${LEVEL_WORDS[ranked[0].level]}) and quietest in ${ranked[ranked.length - 1].region} (${LEVEL_WORDS[ranked[ranked.length - 1].level]}).`,
    );
  }
  if (input.policyMode === 'robust') {
    parts.push(
      'Levels below use the worst-case (95th percentile) view, so they read higher than the expected forecast.',
    );
  }

  return {
    headline: parts.join(' '),
    windowLabel: `Daylight ${hh(hours[0])}–${hh(hours[hours.length - 1] + 1)} UTC`,
    regions,
    caveat:
      'Generated from the forecast model and Open-Meteo weather, not by AI. Traffic levels are the model’s 0–100 index. The altitude split is an estimate from fixed rules based on cloud base, not learned from data, so treat heights as a guide.',
  };
}

export function trafficOutlookAsText(o: TrafficOutlook): string {
  return [o.headline, '', ...o.regions.map((r) => `${r.region}: ${r.text}`), '', o.caveat].join('\n');
}
