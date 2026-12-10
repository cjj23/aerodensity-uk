import fs from 'node:fs';
import {
  UK_SECTORS,
  type AirspaceEventInfo,
  type AirspaceEventType,
  type CalendarDayStatus,
  type UkSector,
  type LiveEventsFeedStatus,
} from '../shared/ukAirspace.ts';
import liveSnapshotJson from '../../data/uk_live_events.json';
import { liveRecordsToAirspaceEvents, type LiveEventsSnapshot } from './liveEvents.ts';
import { getEventImpact } from './eventImpact.ts';

const CUSTOM_EVENTS_CACHE_PATH = '/tmp/uk_aerodensity_custom_events_v1.json';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toIsoDate(year: number, month: number, day: number): string {
  const d = new Date(Date.UTC(year, month - 1, day));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function addDaysIso(dateIso: string, deltaDays: number): string {
  const d = new Date(`${dateIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

/**
 * Anonymous Gregorian algorithm (Meeus/Jones/Butcher) for Easter Sunday UTC.
 */
function computeEasterSundayIso(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return toIsoDate(year, month, day);
}

function nthWeekdayOfMonthIso(year: number, month: number, targetDow: number, nth: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const offset = (targetDow - first.getUTCDay() + 7) % 7;
  const day = 1 + offset + (nth - 1) * 7;
  return toIsoDate(year, month, day);
}

function lastWeekdayOfMonthIso(year: number, month: number, targetDow: number): string {
  const last = new Date(Date.UTC(year, month, 0));
  const offset = (last.getUTCDay() - targetDow + 7) % 7;
  const day = last.getUTCDate() - offset;
  return toIsoDate(year, month, day);
}

function substituteWeekdayIso(year: number, month: number, day: number): string {
  const d = new Date(Date.UTC(year, month - 1, day));
  const dow = d.getUTCDay();
  if (dow === 6) return toIsoDate(year, month, day + 2);
  if (dow === 0) return toIsoDate(year, month, day + 1);
  return toIsoDate(year, month, day);
}

interface YearlyHolidayTable {
  byRegion: Record<string, Map<string, string>>;
  nationalDates: Map<string, string>;
  easterSundayIso: string;
}

const yearlyHolidayCache = new Map<number, YearlyHolidayTable>();
const calendarStatusCache = new Map<string, CalendarDayStatus>();

const REGIONS: UkSector['region'][] = [
  'South East & London',
  'South & South West',
  'Midlands & East',
  'North & Wales',
  'Scotland',
  'Northern Ireland',
];

function getYearlyHolidayTable(year: number): YearlyHolidayTable {
  const cached = yearlyHolidayCache.get(year);
  if (cached) return cached;

  const easterSundayIso = computeEasterSundayIso(year);
  const goodFriday = addDaysIso(easterSundayIso, -2);
  const easterMonday = addDaysIso(easterSundayIso, 1);
  const earlyMay = nthWeekdayOfMonthIso(year, 5, 1, 1);
  const springBank = year === 2022 ? '2022-06-02' : lastWeekdayOfMonthIso(year, 5, 1);
  const augFirstMon = nthWeekdayOfMonthIso(year, 8, 1, 1);
  const augLastMon = lastWeekdayOfMonthIso(year, 8, 1);

  const xmasDow = new Date(Date.UTC(year, 11, 25)).getUTCDay();
  let xmasObs = `${year}-12-25`;
  let boxingObs = `${year}-12-26`;
  if (xmasDow === 5) {
    boxingObs = `${year}-12-28`;
  } else if (xmasDow === 6) {
    xmasObs = `${year}-12-27`;
    boxingObs = `${year}-12-28`;
  } else if (xmasDow === 0) {
    boxingObs = `${year}-12-26`;
    xmasObs = `${year}-12-27`;
  }

  const newYearObs = substituteWeekdayIso(year, 1, 1);

  const byRegion: Record<string, Map<string, string>> = {};
  const nationalDates = new Map<string, string>();

  for (const reg of REGIONS) {
    const map = new Map<string, string>();
    map.set(newYearObs, "New Year's Day Bank Holiday");
    map.set(goodFriday, 'Good Friday');
    map.set(earlyMay, 'Early May Bank Holiday');
    map.set(springBank, 'Spring Bank Holiday');
    map.set(xmasObs, 'Christmas Day Bank Holiday');
    map.set(boxingObs, 'Boxing Day Bank Holiday');

    if (year === 2022) {
      map.set('2022-06-03', 'Platinum Jubilee Bank Holiday');
      map.set('2022-09-19', 'State Funeral Bank Holiday');
    }
    if (year === 2023) {
      map.set('2023-05-08', 'Coronation Bank Holiday');
    }

    if (reg === 'Scotland') {
      const jan2Dow = new Date(Date.UTC(year, 0, 2)).getUTCDay();
      const jan2Obs =
        jan2Dow === 6
          ? `${year}-01-04`
          : jan2Dow === 0
          ? `${year}-01-04`
          : jan2Dow === 1 && newYearObs === `${year}-01-02`
          ? `${year}-01-03`
          : `${year}-01-02`;
      map.set(jan2Obs, '2nd January Bank Holiday (Scotland)');
      map.set(augFirstMon, 'Summer Bank Holiday (Scotland)');
      map.set(substituteWeekdayIso(year, 11, 30), "St Andrew's Day (Scotland)");
    } else if (reg === 'Northern Ireland') {
      map.set(easterMonday, 'Easter Monday');
      map.set(substituteWeekdayIso(year, 3, 17), "St Patrick's Day (NI)");
      map.set(substituteWeekdayIso(year, 7, 12), 'Battle of the Boyne Bank Holiday (NI)');
      map.set(augLastMon, 'Late Summer Bank Holiday');
    } else {
      map.set(easterMonday, 'Easter Monday');
      map.set(augLastMon, 'Late Summer Bank Holiday');
    }

    for (const [dt, label] of map.entries()) {
      if (!nationalDates.has(dt)) {
        nationalDates.set(dt, label);
      }
    }
    byRegion[reg] = map;
  }

  const entry: YearlyHolidayTable = { byRegion, nationalDates, easterSundayIso };
  yearlyHolidayCache.set(year, entry);
  return entry;
}

function getSchoolHolidayLabel(dateIso: string, region?: UkSector['region']): string | null {
  const year = Number(dateIso.slice(0, 4));
  const mmdd = dateIso.slice(5);
  const { easterSundayIso } = getYearlyHolidayTable(year);

  if (mmdd >= '12-20' || mmdd <= '01-04') {
    return 'Christmas & New Year School Holidays';
  }

  const febThirdMon = nthWeekdayOfMonthIso(year, 2, 1, 3);
  if (dateIso >= addDaysIso(febThirdMon, -2) && dateIso <= addDaysIso(febThirdMon, 6)) {
    return 'February Half-Term';
  }

  if (dateIso >= addDaysIso(easterSundayIso, -9) && dateIso <= addDaysIso(easterSundayIso, 7)) {
    return 'Easter School Holidays';
  }

  const mayLastMon = lastWeekdayOfMonthIso(year, 5, 1);
  if (dateIso >= addDaysIso(mayLastMon, -2) && dateIso <= addDaysIso(mayLastMon, 6)) {
    return 'May Half-Term';
  }

  if (region === 'Scotland') {
    if (mmdd >= '06-28' && mmdd <= '08-16') {
      return 'Scottish Summer School Holidays';
    }
  } else if (mmdd >= '07-21' && mmdd <= '09-01') {
    return 'UK Summer School Holidays';
  }

  const octLastMon = lastWeekdayOfMonthIso(year, 10, 1);
  if (dateIso >= addDaysIso(octLastMon, -2) && dateIso <= addDaysIso(octLastMon, 6)) {
    return 'October Half-Term';
  }

  return null;
}

export function getUkCalendarStatus(dateIso: string, region?: UkSector['region']): CalendarDayStatus {
  const cacheKey = `${dateIso}|${region ?? 'ALL'}`;
  const hit = calendarStatusCache.get(cacheKey);
  if (hit) return hit;

  const year = Number(dateIso.slice(0, 4));
  const mmdd = dateIso.slice(5);
  const month = Number(dateIso.slice(5, 7));
  const table = getYearlyHolidayTable(year);
  const lookup = region ? table.byRegion[region] ?? table.nationalDates : table.nationalDates;

  const bankHolidayName = lookup.get(dateIso) ?? null;
  const isBankHoliday = bankHolidayName !== null;

  // Festive airfield shutdown period (Dec 24 – Jan 02): clubs, towers, and fuel pumps largely closed
  const isFestiveShutdown = mmdd >= '12-24' || mmdd <= '01-02';

  // Active VFR Bank Holiday long-weekend surge applies strictly outside the Dec/Jan festive shutdown
  const d = new Date(`${dateIso}T00:00:00Z`);
  const dow = d.getUTCDay();
  let isBankHolidayWeekend = !isFestiveShutdown && month >= 3 && month <= 11 && isBankHoliday;
  if (!isBankHolidayWeekend && !isFestiveShutdown && month >= 3 && month <= 11 && (dow === 0 || dow === 6 || dow === 5)) {
    for (const offset of [-3, -2, -1, 1, 2, 3]) {
      const cand = addDaysIso(dateIso, offset);
      const candMmdd = cand.slice(5);
      if (candMmdd < '12-24' && candMmdd > '01-02' && lookup.has(cand)) {
        isBankHolidayWeekend = true;
        break;
      }
    }
  }

  const schoolHolidayName = getSchoolHolidayLabel(dateIso, region);
  const status: CalendarDayStatus = {
    isBankHoliday,
    bankHolidayName,
    isBankHolidayWeekend,
    isFestiveShutdown,
    isSchoolHoliday: schoolHolidayName !== null,
    schoolHolidayName,
  };

  calendarStatusCache.set(cacheKey, status);
  return status;
}

let builtEventsCacheYearMin = 0;
let builtEventsCacheYearMax = 0;
let builtCuratedEvents: AirspaceEventInfo[] = [];
let customEventsCache: AirspaceEventInfo[] | undefined = undefined;
let regionalIntensityIndexCache: Map<string, number> | null = null;

/**
 * Curated 5-year UK non-gliding aviation event catalog (2021–2027), grounded in verified
 * historical dates for 2022–2026 airshows, grassroots GA fly-ins, VIP helicopter RA(T)s,
 * and military exercises. Gliding competitions (BGA Nationals) are intentionally excluded
 * because FLARM-only sailplanes are underrepresented in ADS-B target archives.
 */
function buildYearlyCuratedEvents(year: number): AirspaceEventInfo[] {
  const events: AirspaceEventInfo[] = [];

  // 1. Cheltenham Festival VIP Helicopter Shuttle (2nd Tue-Fri of March)
  const marSecondTue = nthWeekdayOfMonthIso(year, 3, 2, 2);
  events.push({
    id: `cheltenham-heli-${year}`,
    title: 'Cheltenham Festival Heliport & Cotswold Shuttle',
    type: 'RA(T) NOTAM',
    region: 'South & South West',
    sectorId: 'egbp',
    icaoOrCode: 'EGBP',
    startDateIso: marSecondTue,
    endDateIso: addDaysIso(marSecondTue, 3),
    startHourUtc: 8,
    endHourUtc: 18,
    notamRef: `AIC Y-Series Cheltenham Heli Routes SFC–2500ft`,
    congestionDeltaPts: 15,
    regionalWeight: 0.56,
    summary: 'Dense corporate rotary-wing shuttles routing between London Heliport, Oxford, Staverton, and Kemble.',
  });

  // 2. Bodmin Kernow Fly-In & Compton Abbas Spring Vintage Fly-In (April)
  const aprThirdSat = nthWeekdayOfMonthIso(year, 4, 6, 3);
  events.push({
    id: `bodmin-spring-flyin-${year}`,
    title: 'Bodmin Kernow Spring GA Fly-In',
    type: 'Fly-In',
    region: 'South & South West',
    sectorId: 'egla',
    icaoOrCode: 'EGLA',
    startDateIso: aprThirdSat,
    endDateIso: addDaysIso(aprThirdSat, 1),
    startHourUtc: 9,
    endHourUtc: 17,
    notamRef: `EGTT/QFAXX EGLA PPR Fly-In`,
    congestionDeltaPts: 14,
    regionalWeight: 0.45,
    summary: 'South West LAA strut & touring light aircraft convergence into Bodmin grass runways.',
  });

  const aprFourthSat = year === 2026 ? '2026-04-25' : nthWeekdayOfMonthIso(year, 4, 6, 4);
  events.push({
    id: `compton-spring-${year}`,
    title: 'Compton Abbas Spring Vintage Fly-In',
    type: 'Fly-In',
    region: 'South & South West',
    sectorId: 'egha',
    icaoOrCode: 'EGHA',
    startDateIso: aprFourthSat,
    endDateIso: addDaysIso(aprFourthSat, 1),
    startHourUtc: 9,
    endHourUtc: 17,
    notamRef: `EGTT/QFAXX EGHA Vintage Weekend`,
    congestionDeltaPts: 16,
    regionalWeight: 0.52,
    summary: 'High-density pre-1970 vintage taildragger & GA arrivals along the Cranborne Chase ridge.',
  });

  // 3. Popham Microlight Trade Fair & Spring Fly-In (1st weekend of May)
  const mayFirstSat = nthWeekdayOfMonthIso(year, 5, 6, 1);
  events.push({
    id: `popham-fair-${year}`,
    title: 'Popham Microlight Trade Fair & Fly-In',
    type: 'Fly-In',
    region: 'South East & London',
    sectorId: 'eghp',
    icaoOrCode: 'EGHP',
    startDateIso: mayFirstSat,
    endDateIso: addDaysIso(mayFirstSat, 1),
    startHourUtc: 8,
    endHourUtc: 17,
    notamRef: `AIC P-Series EGHP PPR Slot`,
    congestionDeltaPts: 18,
    regionalWeight: 0.60,
    summary: '400+ visiting light aircraft & microlights converging on Popham grass circuit below London TMA.',
  });

  // 4. Shuttleworth Collection Airshows — Old Warden (May, Jun, Jul, Aug, Oct)
  const shuttleworthDates: Array<[string, string]> =
    year === 2026
      ? [
          ['2026-05-10', 'Season Premiere'],
          ['2026-05-30', 'Wings & Wheels'],
          ['2026-06-27', 'Festival of Flight'],
          ['2026-07-25', 'Summer Air Show'],
          ['2026-08-15', 'Flying Proms'],
          ['2026-08-29', 'Military Airshow'],
          ['2026-10-04', 'Race Day Finale'],
        ]
      : [
          [nthWeekdayOfMonthIso(year, 5, 0, 2), 'Season Premiere'],
          [lastWeekdayOfMonthIso(year, 6, 6), 'Festival of Flight'],
          [lastWeekdayOfMonthIso(year, 7, 6), 'Summer Air Show'],
          [nthWeekdayOfMonthIso(year, 8, 6, 3), 'Flying Proms'],
          [ nthWeekdayOfMonthIso(year, 10, 0, 1), 'Race Day Finale'],
        ];
  for (const [dt, sub] of shuttleworthDates) {
    events.push({
      id: `shuttleworth-${dt}`,
      title: `Shuttleworth Old Warden — ${sub}`,
      type: 'Airshow',
      region: 'Midlands & East',
      sectorId: 'egtc',
      icaoOrCode: 'EGTC',
      startDateIso: dt,
      endDateIso: sub === 'Festival of Flight' ? addDaysIso(dt, 1) : dt,
      startHourUtc: 10,
      endHourUtc: 19,
      notamRef: `EGTT/QRTCA Old Warden RA(T) SFC–3500ft`,
      congestionDeltaPts: 16,
      regionalWeight: 0.56,
      summary: 'Active vintage display RA(T) & visiting GA fly-in slot arrivals east of Cranfield/Luton.',
    });
  }

  // 5. RAF Cosford Air Show (exact verified June Sunday dates 2022–2026)
  const cosfordDateMap: Record<number, string> = {
    2022: '2022-06-12',
    2023: '2023-06-11',
    2024: '2024-06-09',
    2025: '2025-06-08',
    2026: '2026-06-14',
  };
  const cosfordSun = cosfordDateMap[year] ?? nthWeekdayOfMonthIso(year, 6, 0, 2);
  events.push({
    id: `raf-cosford-${year}`,
    title: 'RAF Cosford Air Show & Midlands RA(T)',
    type: 'Airshow',
    region: 'Midlands & East',
    sectorId: 'egcv',
    icaoOrCode: 'EGCV',
    startDateIso: cosfordSun,
    endDateIso: cosfordSun,
    startHourUtc: 8,
    endHourUtc: 18,
    notamRef: `AIC Mauve EGWC Cosford RA(T) SFC–6500ft`,
    congestionDeltaPts: 21,
    regionalWeight: 0.76,
    summary: 'Premier RAF single-day airshow RA(T) & display transits compressing Shropshire/West Midlands Class G.',
  });

  // 6. AeroExpo UK & Royal Ascot Heli Shuttle (mid-June)
  const junSecondThu = nthWeekdayOfMonthIso(year, 6, 4, 2);
  events.push({
    id: `aeroexpo-uk-${year}`,
    title: 'AeroExpo UK — General Aviation Exhibition Fly-In',
    type: 'Fly-In',
    region: 'South East & London',
    sectorId: 'egtb',
    icaoOrCode: 'EGTB',
    startDateIso: junSecondThu,
    endDateIso: addDaysIso(junSecondThu, 2),
    startHourUtc: 8,
    endHourUtc: 17,
    notamRef: `EGTT/QFAXX Slot Arrival`,
    congestionDeltaPts: 18,
    regionalWeight: 0.65,
    summary: 'Heavy VFR inbound slot arrivals & demo circuits beneath London TMA 2,500 ft shelf.',
  });

  const junThirdTue = nthWeekdayOfMonthIso(year, 6, 2, 3);
  events.push({
    id: `royal-ascot-${year}`,
    title: 'Royal Ascot Heliport & Thames Valley LHR Coordination',
    type: 'RA(T) NOTAM',
    region: 'South East & London',
    sectorId: 'eglk',
    icaoOrCode: 'EGLK',
    startDateIso: junThirdTue,
    endDateIso: addDaysIso(junThirdTue, 4),
    startHourUtc: 9,
    endHourUtc: 18,
    notamRef: `AIC Y-Series Ascot Heli Procedures SFC–2000ft`,
    congestionDeltaPts: 17,
    regionalWeight: 0.64,
    summary: 'Intense VIP helicopter shuttles adjacent to Heathrow CTR & Blackbushe/White Waltham.',
  });

  // 7. IWM Duxford Summer Air Show (exact verified dates: moved to Jul 4–5 in 2026!)
  const duxfordSummerMap: Record<number, string> = {
    2022: '2022-06-18',
    2023: '2023-06-24',
    2024: '2024-06-22',
    2025: '2025-06-21',
    2026: '2026-07-04',
  };
  const duxSummerSat = duxfordSummerMap[year] ?? nthWeekdayOfMonthIso(year, 6, 6, 3);
  events.push({
    id: `duxford-summer-${year}`,
    title: 'IWM Duxford Summer Air Show & RA(T)',
    type: 'Airshow',
    region: 'South East & London',
    sectorId: 'egsu',
    icaoOrCode: 'EGSU',
    startDateIso: duxSummerSat,
    endDateIso: addDaysIso(duxSummerSat, 1),
    startHourUtc: 9,
    endHourUtc: 17,
    notamRef: `EGTT/QRTCA Duxford RA(T) SFC–4500ft`,
    congestionDeltaPts: 22,
    regionalWeight: 0.78,
    summary: 'Active warbird display RA(T) & intense VFR transit skirting Stansted CTA northern edge.',
  });

  // 8. Glastonbury Festival Heli Shuttles & RA(T) (2022–2025; 2026 was official fallow year!)
  if (year !== 2026) {
    const junLastWed = lastWeekdayOfMonthIso(year, 6, 3);
    events.push({
      id: `glastonbury-rat-${year}`,
      title: 'Glastonbury Festival RA(T) & Rotary Shuttles',
      type: 'RA(T) NOTAM',
      region: 'South & South West',
      sectorId: 'egha',
      icaoOrCode: 'EGHA',
      startDateIso: junLastWed,
      endDateIso: addDaysIso(junLastWed, 5),
      startHourUtc: 8,
      endHourUtc: 20,
      notamRef: `AIC Mauve Pilton RA(T) SFC–3100ft`,
      congestionDeltaPts: 16,
      regionalWeight: 0.58,
      summary: 'Strict Pilton RA(T) & high-volume charter helicopter shuttles across Somerset/Dorset.',
    });
  }

  // 9. Wimbledon Championships London Heli Corridor & Scottish Aero Club Fly-In (late June / early July)
  const junLastMon = lastWeekdayOfMonthIso(year, 6, 1);
  events.push({
    id: `wimbledon-heli-${year}`,
    title: 'Wimbledon Championships London Heli Routes',
    type: 'RA(T) NOTAM',
    region: 'South East & London',
    sectorId: 'egkr',
    icaoOrCode: 'EGKR',
    startDateIso: junLastMon,
    endDateIso: addDaysIso(junLastMon, 13),
    startHourUtc: 9,
    endHourUtc: 19,
    notamRef: `EGTT/QRTCA Wimbledon RA(T) SFC–1500ft`,
    congestionDeltaPts: 13,
    regionalWeight: 0.48,
    summary: 'Elevated rotary-wing traffic & southern London CTR/Redhill transit coordination.',
  });

  const junFourthSat = nthWeekdayOfMonthIso(year, 6, 6, 4);
  events.push({
    id: `perth-flyin-${year}`,
    title: 'Scottish Aero Club Midsummer Fly-In',
    type: 'Fly-In',
    region: 'Scotland',
    sectorId: 'egpt',
    icaoOrCode: 'EGPT',
    startDateIso: junFourthSat,
    endDateIso: addDaysIso(junFourthSat, 1),
    startHourUtc: 9,
    endHourUtc: 17,
    notamRef: `EGPX/QFAXX Perth Fly-In`,
    congestionDeltaPts: 16,
    regionalWeight: 0.54,
    summary: 'Elevated Scottish GA touring arrivals & Tay Valley circuit density.',
  });

  // 10. Cotswold Airport (Kemble) Open Weekend & Silverstone F1 British GP (early July)
  const julFirstSat = year === 2026 ? '2026-07-04' : nthWeekdayOfMonthIso(year, 7, 6, 1);
  events.push({
    id: `kemble-open-${year}`,
    title: 'Cotswold Airport (Kemble) Open Weekend Fly-In',
    type: 'Fly-In',
    region: 'South & South West',
    sectorId: 'egbp',
    icaoOrCode: 'EGBP',
    startDateIso: julFirstSat,
    endDateIso: addDaysIso(julFirstSat, 1),
    startHourUtc: 8,
    endHourUtc: 17,
    notamRef: `EGTT/QFAXX EGBP Slot Fly-In`,
    congestionDeltaPts: 18,
    regionalWeight: 0.62,
    summary: 'Booked GA slot fly-in & heritage jet static weekend at Kemble.',
  });

  const silverstoneFriMap: Record<number, string> = {
    2022: '2022-07-01',
    2023: '2023-07-07',
    2024: '2024-07-05',
    2025: '2025-07-04',
    2026: '2026-07-03',
  };
  const silverstoneFri = silverstoneFriMap[year] ?? nthWeekdayOfMonthIso(year, 7, 5, 1);
  events.push({
    id: `silverstone-f1-${year}`,
    title: 'Silverstone British F1 GP Heliport & RA(T)',
    type: 'RA(T) NOTAM',
    region: 'Midlands & East',
    sectorId: 'egbk',
    icaoOrCode: 'EGBK',
    startDateIso: silverstoneFri,
    endDateIso: addDaysIso(silverstoneFri, 2),
    startHourUtc: 7,
    endHourUtc: 19,
    notamRef: `AIC Mauve Silverstone RA(T) SFC–3500ft`,
    congestionDeltaPts: 24,
    regionalWeight: 0.86,
    summary: 'Busiest rotary-wing weekend in UK airspace; Turweston/Sywell/Cranfield feeder saturation.',
  });

  // 11. Wales / Swansea Bay Airshow (shifted to Jul 25–26 in 2026!)
  const swanseaSatMap: Record<number, string> = {
    2022: '2022-07-02',
    2023: '2023-07-01',
    2024: '2024-07-06',
    2025: '2025-07-05',
    2026: '2026-07-25',
  };
  const swanseaSat = swanseaSatMap[year] ?? nthWeekdayOfMonthIso(year, 7, 6, 1);
  events.push({
    id: `swansea-airshow-${year}`,
    title: 'Wales National Airshow — Swansea Bay RA(T)',
    type: 'Airshow',
    region: 'North & Wales',
    sectorId: 'egfe',
    icaoOrCode: 'EGFE',
    startDateIso: swanseaSat,
    endDateIso: addDaysIso(swanseaSat, 1),
    startHourUtc: 10,
    endHourUtc: 17,
    notamRef: `EGTT/QRTCA Swansea Bay RA(T) SFC–5500ft`,
    congestionDeltaPts: 17,
    regionalWeight: 0.60,
    summary: 'Red Arrows, Typhoon & BBMF coastal display RA(T) and South Wales spectator VFR transits.',
  });

  // 12. Goodwood Festival of Speed RA(T) (mid-July)
  const julSecondThu = nthWeekdayOfMonthIso(year, 7, 4, 2);
  events.push({
    id: `goodwood-fos-${year}`,
    title: 'Goodwood Festival of Speed Airspace RA(T) & Helipad',
    type: 'RA(T) NOTAM',
    region: 'South East & London',
    sectorId: 'egka',
    icaoOrCode: 'EGKA',
    startDateIso: julSecondThu,
    endDateIso: addDaysIso(julSecondThu, 3),
    startHourUtc: 8,
    endHourUtc: 18,
    notamRef: `EGTT/QRTCA Goodwood RA(T) SFC–4000ft`,
    congestionDeltaPts: 17,
    regionalWeight: 0.62,
    summary: 'Aerial displays & VIP helicopters funnel South Coast VFR traffic along Shoreham corridor.',
  });

  // 13. RIAT RAF Fairford (exact verified July Thu-Sun dates 2022–2026)
  const riatThuMap: Record<number, string> = {
    2022: '2022-07-14',
    2023: '2023-07-13',
    2024: '2024-07-18',
    2025: '2025-07-17',
    2026: '2026-07-16',
  };
  const riatThu = riatThuMap[year] ?? addDaysIso(nthWeekdayOfMonthIso(year, 7, 5, 3), -1);
  events.push({
    id: `riat-fairford-${year}`,
    title: 'RIAT RAF Fairford Display & Cotswold RA(T)',
    type: 'Airshow',
    region: 'South & South West',
    sectorId: 'egbp',
    icaoOrCode: 'EGBP',
    startDateIso: riatThu,
    endDateIso: addDaysIso(riatThu, 4),
    startHourUtc: 7,
    endHourUtc: 18,
    notamRef: `AIC Mauve EGVA RIAT RA(T) SFC–FL105`,
    congestionDeltaPts: 25,
    regionalWeight: 0.92,
    summary: 'Massive Cotswold RA(T) & Brize Norton CTR pinch severely compresses surrounding Class G corridors.',
  });

  // 14. Farnborough International Airshow RA(T) (even years: exact verified dates)
  if (year % 2 === 0) {
    const farnMonMap: Record<number, string> = {
      2022: '2022-07-18',
      2024: '2024-07-22',
      2026: '2026-07-20',
    };
    const farnMon = farnMonMap[year] ?? nthWeekdayOfMonthIso(year, 7, 1, 4);
    events.push({
      id: `farnborough-airshow-${year}`,
      title: 'Farnborough International Airshow RA(T)',
      type: 'RA(T) NOTAM',
      region: 'South East & London',
      sectorId: 'eglk',
      icaoOrCode: 'EGLK',
      startDateIso: farnMon,
      endDateIso: addDaysIso(farnMon, 4),
      startHourUtc: 8,
      endHourUtc: 18,
      notamRef: `AIC Mauve EGLF RA(T) SFC–5500ft`,
      congestionDeltaPts: 22,
      regionalWeight: 0.86,
      summary: 'Expanded Farnborough display RA(T) restricts Blackbushe circuits & compresses western London TMA transit.',
    });
  }

  // 15. British Powered Aerobatics Open Championship — Sywell (late July)
  const julFourthTue = year === 2026 ? '2026-07-21' : nthWeekdayOfMonthIso(year, 7, 2, 4);
  events.push({
    id: `sywell-aerobatics-${year}`,
    title: 'British Powered Aerobatics Open — Sywell Box',
    type: 'Fly-In',
    region: 'Midlands & East',
    sectorId: 'egbk',
    icaoOrCode: 'EGBK',
    startDateIso: julFourthTue,
    endDateIso: addDaysIso(julFourthTue, 4),
    startHourUtc: 9,
    endHourUtc: 18,
    notamRef: `EGTT/QWELW Sywell Aerobatic Box SFC–4000ft`,
    congestionDeltaPts: 15,
    regionalWeight: 0.52,
    summary: 'Continuous Competition Aerobatic Box activity & visiting GA arrivals at Sywell.',
  });

  // 16. Blackpool, Eastbourne, Clacton, Southport, Rhyl & Bournemouth Coastal Airshows (Jul–Sep)
  const blackpoolSatMap: Record<number, string> = {
    2022: '2022-08-13',
    2023: '2023-08-12',
    2024: '2024-08-10',
    2025: '2025-08-09',
    2026: '2026-08-08',
  };
  const bpSat = blackpoolSatMap[year] ?? nthWeekdayOfMonthIso(year, 8, 6, 2);
  events.push({
    id: `blackpool-airshow-${year}`,
    title: 'Blackpool Seafront Airshow & Coastal RA(T)',
    type: 'Airshow',
    region: 'North & Wales',
    sectorId: 'egcb',
    icaoOrCode: 'EGCB',
    startDateIso: bpSat,
    endDateIso: addDaysIso(bpSat, 1),
    startHourUtc: 10,
    endHourUtc: 17,
    notamRef: `EGTT/QRTCA Blackpool RA(T) SFC–6000ft`,
    congestionDeltaPts: 18,
    regionalWeight: 0.65,
    summary: 'Coastal display RA(T) increases inland VFR routing via Manchester Low Level Route & Barton.',
  });

  const eastbourneThuMap: Record<number, string> = {
    2022: '2022-08-18',
    2023: '2023-08-17',
    2024: '2024-08-15',
    2025: '2025-08-14',
    2026: '2026-08-13',
  };
  const ebThu = eastbourneThuMap[year] ?? nthWeekdayOfMonthIso(year, 8, 4, 3);
  events.push({
    id: `eastbourne-airbourne-${year}`,
    title: 'Airbourne: Eastbourne International Airshow RA(T)',
    type: 'Airshow',
    region: 'South East & London',
    sectorId: 'egka',
    icaoOrCode: 'EGKA',
    startDateIso: ebThu,
    endDateIso: addDaysIso(ebThu, 3),
    startHourUtc: 10,
    endHourUtc: 18,
    notamRef: `AIC Mauve Eastbourne RA(T) SFC–5500ft`,
    congestionDeltaPts: 19,
    regionalWeight: 0.70,
    summary: '4-day South Coast display RA(T) & heavy warbird/GA staging via Shoreham, Redhill, and Biggin Hill.',
  });

  const clactonThuMap: Record<number, string> = {
    2022: '2022-08-25',
    2023: '2023-08-24',
    2024: '2024-08-22',
    2025: '2025-08-21',
    2026: '2026-08-27',
  };
  const clactonThu = clactonThuMap[year] ?? nthWeekdayOfMonthIso(year, 8, 4, 4);
  events.push({
    id: `clacton-airshow-${year}`,
    title: 'Clacton Seafront & Twilight Airshow RA(T)',
    type: 'Airshow',
    region: 'South East & London',
    sectorId: 'egto',
    icaoOrCode: 'EGTO',
    startDateIso: clactonThu,
    endDateIso: addDaysIso(clactonThu, 1),
    startHourUtc: 11,
    endHourUtc: 20,
    notamRef: `EGTT/QRTCA Clacton RA(T) SFC–5000ft`,
    congestionDeltaPts: 16,
    regionalWeight: 0.58,
    summary: 'Essex coastal RA(T) & display transits across Southend, Earls Colne, and Thames Estuary.',
  });

  const southportSatMap: Record<number, string> = {
    2022: '2022-07-09',
    2023: '2023-09-09',
    2024: '2024-07-13',
    2025: '2025-08-30',
    2026: '2026-08-29',
  };
  const spSat = southportSatMap[year] ?? lastWeekdayOfMonthIso(year, 8, 6);
  events.push({
    id: `southport-airshow-${year}`,
    title: 'Southport Coastal Air Show RA(T)',
    type: 'Airshow',
    region: 'North & Wales',
    sectorId: 'egcb',
    icaoOrCode: 'EGCB',
    startDateIso: spSat,
    endDateIso: addDaysIso(spSat, 1),
    startHourUtc: 10,
    endHourUtc: 17,
    notamRef: `EGTT/QRTCA Southport RA(T) SFC–5500ft`,
    congestionDeltaPts: 16,
    regionalWeight: 0.58,
    summary: 'Merseyside coastal RA(T) & North West display staging.',
  });

  // Rhyl Airshow ran in 2022 & 2023 only (cancelled 2024–2026)
  if (year === 2022 || year === 2023) {
    const rhylSat = year === 2022 ? '2022-08-27' : '2023-08-26';
    events.push({
      id: `rhyl-airshow-${year}`,
      title: 'Rhyl North Wales Coastal Airshow RA(T)',
      type: 'Airshow',
      region: 'North & Wales',
      sectorId: 'egck',
      icaoOrCode: 'EGCK',
      startDateIso: rhylSat,
      endDateIso: addDaysIso(rhylSat, 1),
      startHourUtc: 10,
      endHourUtc: 17,
      notamRef: `EGTT/QRTCA Rhyl RA(T) SFC–5500ft`,
      congestionDeltaPts: 16,
      regionalWeight: 0.56,
      summary: 'North Wales coastal display RA(T) & Red Arrows/BBMF staging.',
    });
  }

  // Bournemouth Air Festival (active 2021–2024)
  if (year <= 2024) {
    const bmouthThuMap: Record<number, string> = {
      2022: '2022-09-01',
      2023: '2023-08-31',
      2024: '2024-08-29',
    };
    const bmThu = bmouthThuMap[year] ?? lastWeekdayOfMonthIso(year, 8, 4);
    events.push({
      id: `bournemouth-airfest-${year}`,
      title: 'Bournemouth Seafront Air Festival RA(T)',
      type: 'Airshow',
      region: 'South & South West',
      sectorId: 'egha',
      icaoOrCode: 'EGHA',
      startDateIso: bmThu,
      endDateIso: addDaysIso(bmThu, year === 2024 ? 2 : 3),
      startHourUtc: 10,
      endHourUtc: 19,
      notamRef: `AIC Mauve Bournemouth RA(T) SFC–6000ft`,
      congestionDeltaPts: 20,
      regionalWeight: 0.72,
      summary: 'Major Dorset coastal RA(T) & display holding compressing Solent/Compton Abbas VFR corridors.',
    });
  }

  // 17. Compton Abbas Summer & Autumn Vintage Fly-Ins
  const augFourthSat = year === 2026 ? '2026-08-22' : nthWeekdayOfMonthIso(year, 8, 6, 4);
  events.push({
    id: `compton-summer-${year}`,
    title: 'Compton Abbas Summer Vintage Fly-In',
    type: 'Fly-In',
    region: 'South & South West',
    sectorId: 'egha',
    icaoOrCode: 'EGHA',
    startDateIso: augFourthSat,
    endDateIso: addDaysIso(augFourthSat, 1),
    startHourUtc: 9,
    endHourUtc: 17,
    notamRef: `EGTT/QFAXX EGHA Summer Fly-In`,
    congestionDeltaPts: 16,
    regionalWeight: 0.52,
    summary: 'Peak August grass-strip vintage & touring GA fly-in weekend.',
  });

  // 18. LAA National Rally (Sywell 2022–2024; moved to Leicester EGBG in 2025–2026!)
  const laaStartMap: Record<number, string> = {
    2022: '2022-09-02',
    2023: '2023-09-01',
    2024: '2024-08-30',
    2025: '2025-08-29',
    2026: '2026-09-04',
  };
  const laaFri = laaStartMap[year] ?? nthWeekdayOfMonthIso(year, 9, 5, 1);
  const laaAtLeicester = year >= 2025;
  events.push({
    id: `laa-national-rally-${year}`,
    title: `LAA National Grass Roots Rally — ${laaAtLeicester ? 'Leicester' : 'Sywell'}`,
    type: 'Fly-In',
    region: 'Midlands & East',
    sectorId: laaAtLeicester ? 'egbg' : 'egbk',
    icaoOrCode: laaAtLeicester ? 'EGBG' : 'EGBK',
    startDateIso: laaFri,
    endDateIso: addDaysIso(laaFri, 2),
    startHourUtc: 8,
    endHourUtc: 18,
    notamRef: `AIC Y-Series ${laaAtLeicester ? 'EGBG' : 'EGBK'} LAA Rally ATZ`,
    congestionDeltaPts: 25,
    regionalWeight: 0.90,
    summary: "UK's largest GA fly-in (600+ visiting light aircraft) with intensive VFR arrival streams across the East Midlands.",
  });

  // 19. NI International Airshow, IWM Duxford Battle of Britain, Goodwood Revival & Sywell Classic (September)
  const sepFirstSat = nthWeekdayOfMonthIso(year, 9, 6, 1);
  events.push({
    id: `ni-airshow-${year}`,
    title: 'NI International Airshow (Portrush RA(T))',
    type: 'Airshow',
    region: 'Northern Ireland',
    sectorId: 'egad',
    icaoOrCode: 'EGAD',
    startDateIso: sepFirstSat,
    endDateIso: addDaysIso(sepFirstSat, 1),
    startHourUtc: 10,
    endHourUtc: 17,
    notamRef: `EGPX/QRTCA Portrush RA(T) SFC–5000ft`,
    congestionDeltaPts: 16,
    regionalWeight: 0.58,
    summary: 'Display transit movements & spectator GA touring across Newtownards and North Coast.',
  });

  const duxBobSatMap: Record<number, string> = {
    2022: '2022-09-10',
    2023: '2023-09-09',
    2024: '2024-09-14',
    2025: '2025-09-13',
    2026: '2026-09-12',
  };
  const duxBobSat = duxBobSatMap[year] ?? nthWeekdayOfMonthIso(year, 9, 6, 2);
  events.push({
    id: `duxford-bob-${year}`,
    title: 'IWM Duxford Battle of Britain Air Show',
    type: 'Airshow',
    region: 'South East & London',
    sectorId: 'egsu',
    icaoOrCode: 'EGSU',
    startDateIso: duxBobSat,
    endDateIso: addDaysIso(duxBobSat, 1),
    startHourUtc: 9,
    endHourUtc: 17,
    notamRef: `EGTT/QRTCA Duxford BoB RA(T) SFC–4500ft`,
    congestionDeltaPts: 23,
    regionalWeight: 0.82,
    summary: 'Mass warbird formation RA(T) & dense GA spectators skirting Cambridge/Stansted.',
  });

  const revivalFriMap: Record<number, string> = {
    2022: '2022-09-16',
    2023: '2023-09-08',
    2024: '2024-09-06',
    2025: '2025-09-12',
    2026: '2026-09-18',
  };
  const revivalFri = revivalFriMap[year] ?? nthWeekdayOfMonthIso(year, 9, 5, 3);
  events.push({
    id: `goodwood-revival-${year}`,
    title: 'Goodwood Revival Vintage Fly-In & Helipad',
    type: 'Fly-In',
    region: 'South East & London',
    sectorId: 'egka',
    icaoOrCode: 'EGKA',
    startDateIso: revivalFri,
    endDateIso: addDaysIso(revivalFri, 2),
    startHourUtc: 8,
    endHourUtc: 18,
    notamRef: `EGTT/QFAXX EGHR Revival ATZ`,
    congestionDeltaPts: 20,
    regionalWeight: 0.74,
    summary: 'High-density vintage warbird, GA, and charter helicopter movements along the South Downs.',
  });

  const sepFourthSat = year === 2026 ? '2026-09-26' : nthWeekdayOfMonthIso(year, 9, 6, 4);
  events.push({
    id: `sywell-pistons-props-${year}`,
    title: 'Sywell Classic: Pistons & Props Airshow',
    type: 'Airshow',
    region: 'Midlands & East',
    sectorId: 'egbk',
    icaoOrCode: 'EGBK',
    startDateIso: sepFourthSat,
    endDateIso: addDaysIso(sepFourthSat, 1),
    startHourUtc: 9,
    endHourUtc: 17,
    notamRef: `EGTT/QRTCA Sywell Display RA(T)`,
    congestionDeltaPts: 17,
    regionalWeight: 0.58,
    summary: 'End-of-season Midlands display & classic aircraft fly-in at Sywell.',
  });

  events.push({
    id: `compton-autumn-${year}`,
    title: 'Compton Abbas Autumn Vintage Fly-In',
    type: 'Fly-In',
    region: 'South & South West',
    sectorId: 'egha',
    icaoOrCode: 'EGHA',
    startDateIso: sepFourthSat,
    endDateIso: addDaysIso(sepFourthSat, 1),
    startHourUtc: 9,
    endHourUtc: 17,
    notamRef: `EGTT/QFAXX EGHA Autumn Fly-In`,
    congestionDeltaPts: 15,
    regionalWeight: 0.48,
    summary: 'Late-September vintage GA fly-in weekend at Compton Abbas.',
  });

  // 20. Major UK Military Exercises (Cobra Warrior, Joint/Strike Warrior, Salisbury Plain & Shawbury)
  for (const [m, label] of [
    [3, 'Spring'],
    [9, 'Autumn'],
  ] as const) {
    const firstMon = nthWeekdayOfMonthIso(year, m, 1, 1);
    events.push({
      id: `cobra-warrior-${year}-${m}`,
      title: `Exercise Cobra Warrior (${label}) — ACN / TDA`,
      type: 'Military Exercise',
      region: 'North & Wales',
      sectorId: 'egcj',
      icaoOrCode: 'EGCJ',
      startDateIso: firstMon,
      endDateIso: addDaysIso(firstMon, 18),
      startHourUtc: 9,
      endHourUtc: 16,
      notamRef: `ACN Cobra Warrior / TDA EG-D597`,
      congestionDeltaPts: 13,
      regionalWeight: 0.44,
      summary: 'Multinational RAF Waddington / Spadeadam large-force tactical exercise & low-level corridor transits.',
    });
  }

  for (const [m, label] of [
    [4, 'Spring'],
    [10, 'Autumn'],
  ] as const) {
    const secondMon = nthWeekdayOfMonthIso(year, m, 1, 2);
    events.push({
      id: `joint-warrior-${year}-${m}`,
      title: `Exercise Joint / Strike Warrior (${label})`,
      type: 'Military Exercise',
      region: 'Scotland',
      sectorId: 'egpe',
      icaoOrCode: 'EGPE',
      startDateIso: secondMon,
      endDateIso: addDaysIso(secondMon, 11),
      startHourUtc: 8,
      endHourUtc: 17,
      notamRef: `ACN EGPX Joint Warrior Low-Level`,
      congestionDeltaPts: 13,
      regionalWeight: 0.44,
      summary: 'Tri-service NATO maritime/low-flying exercise across Scottish Highlands and Moray Firth.',
    });
  }

  for (const [m, code] of [
    [3, 'Spring'],
    [10, 'Autumn'],
    [12, 'Winter'],
  ] as const) {
    const secondTue = nthWeekdayOfMonthIso(year, m, 2, 2);
    events.push({
      id: `salisbury-exercise-${year}-${m}`,
      title: `Salisbury Plain Joint UAS & Low-Level Trial (${code})`,
      type: 'Military Exercise',
      region: 'South & South West',
      sectorId: 'egho',
      icaoOrCode: 'EGHO',
      startDateIso: secondTue,
      endDateIso: addDaysIso(secondTue, 3),
      startHourUtc: 8,
      endHourUtc: 17,
      notamRef: `EGTT/QRDCA EG-D123/D125 SFC–4000ft`,
      congestionDeltaPts: 14,
      regionalWeight: 0.48,
      summary: 'Activated Danger Areas EG-D123/D125 & temporary UAS buffer funnel VFR transit past Thruxton/Wallop.',
    });
  }

  for (const m of [5, 12]) {
    const secondTue = nthWeekdayOfMonthIso(year, m, 2, 2);
    events.push({
      id: `lfa7-shawbury-notam-${year}-${m}`,
      title: 'LFA 7 / Shawbury Rotary Concentration NOTAM',
      type: 'Military Exercise',
      region: 'Midlands & East',
      sectorId: 'egcv',
      icaoOrCode: 'EGCV',
      startDateIso: secondTue,
      endDateIso: addDaysIso(secondTue, 2),
      startHourUtc: 9,
      endHourUtc: 16,
      notamRef: `EGTT/QWELW Shawbury Low-Level SFC–2500ft`,
      congestionDeltaPts: 12,
      regionalWeight: 0.42,
      summary: 'Intensive military rotary training & LFA 7 transit advisories near Sleap and Welshpool.',
    });
  }

  return events;
}

function getAllCuratedEvents(minYear = 2021, maxYear = 2027): AirspaceEventInfo[] {
  if (builtEventsCacheYearMin === minYear && builtEventsCacheYearMax === maxYear && builtCuratedEvents.length > 0) {
    return builtCuratedEvents;
  }
  const all: AirspaceEventInfo[] = [];
  for (let y = minYear; y <= maxYear; y++) {
    all.push(...buildYearlyCuratedEvents(y));
  }
  builtEventsCacheYearMin = minYear;
  builtEventsCacheYearMax = maxYear;
  builtCuratedEvents = all;
  regionalIntensityIndexCache = null;
  return all;
}

export function getCustomAirspaceEvents(): AirspaceEventInfo[] {
  if (customEventsCache !== undefined) {
    return customEventsCache;
  }
  try {
    if (fs.existsSync(CUSTOM_EVENTS_CACHE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(CUSTOM_EVENTS_CACHE_PATH, 'utf8')) as unknown;
      if (Array.isArray(parsed)) {
        customEventsCache = parsed as AirspaceEventInfo[];
        return customEventsCache;
      }
    }
  } catch {
    // Ignore corrupted cache
  }
  customEventsCache = [];
  return customEventsCache;
}

export function addCustomAirspaceEvent(input: {
  title: string;
  type: AirspaceEventType;
  sectorId: string;
  startDateIso: string;
  endDateIso?: string;
  startHourUtc?: number;
  endHourUtc?: number;
  notamRef?: string;
  congestionDeltaPts?: number;
  summary?: string;
}): AirspaceEventInfo {
  const sector = UK_SECTORS.find((s) => s.id === input.sectorId) ?? UK_SECTORS[0];
  const startDateIso = input.startDateIso.slice(0, 10);
  const endDateIso = (input.endDateIso ?? startDateIso).slice(0, 10);
  const startHourUtc = Math.max(0, Math.min(23, Math.round(input.startHourUtc ?? 8)));
  const endHourUtc = Math.max(startHourUtc, Math.min(23, Math.round(input.endHourUtc ?? 17)));
  const delta = Math.max(4, Math.min(35, Math.round(input.congestionDeltaPts ?? 18)));

  const created: AirspaceEventInfo = {
    id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: input.title.trim(),
    type: input.type,
    region: sector.region,
    sectorId: sector.id,
    icaoOrCode: sector.icaoOrCode,
    startDateIso,
    endDateIso,
    startHourUtc,
    endHourUtc,
    notamRef: input.notamRef?.trim() || `CUSTOM/${sector.icaoOrCode} SFC–4000ft`,
    congestionDeltaPts: delta,
    regionalWeight: Number(Math.min(0.95, delta / 26).toFixed(2)),
    summary:
      input.summary?.trim() ||
      `Custom ${input.type} active around ${sector.icaoOrCode} (${sector.name}) from ${pad2(startHourUtc)}:00–${pad2(endHourUtc)}:00 UTC.`,
    isCustom: true,
  };

  const existing = getCustomAirspaceEvents();
  const next = [created, ...existing];
  customEventsCache = next;
  regionalIntensityIndexCache = null;
  try {
    fs.writeFileSync(CUSTOM_EVENTS_CACHE_PATH, JSON.stringify(next), 'utf8');
  } catch {
    // Best-effort cache write
  }
  return created;
}

export function deleteCustomAirspaceEvent(eventId: string): boolean {
  const existing = getCustomAirspaceEvents();
  const next = existing.filter((e) => e.id !== eventId);
  if (next.length === existing.length) return false;
  customEventsCache = next;
  regionalIntensityIndexCache = null;
  try {
    fs.writeFileSync(CUSTOM_EVENTS_CACHE_PATH, JSON.stringify(next), 'utf8');
  } catch {
    // Best-effort cache write
  }
  return true;
}

const liveSnapshot = liveSnapshotJson as unknown as LiveEventsSnapshot;
let liveEventsCache: AirspaceEventInfo[] | null = null;

/** Events from the live CAA SkyWise RA(T) feed, as baked into data/uk_live_events.json at build time. */
export function getLiveAirspaceEvents(): AirspaceEventInfo[] {
  if (!liveEventsCache) liveEventsCache = liveRecordsToAirspaceEvents(liveSnapshot.events ?? []);
  return liveEventsCache;
}

export function getLiveEventsFeedStatus(fromDateIso: string): LiveEventsFeedStatus {
  const upcoming = (liveSnapshot.events ?? []).filter((e) => e.endDateIso && e.endDateIso >= fromDateIso);
  return {
    source: liveSnapshot.source,
    sourceUrl: liveSnapshot.sourceUrl,
    fetchedAtIso: liveSnapshot.fetchedAtIso,
    status: liveSnapshot.status,
    appliedUpcomingCount: upcoming.filter((e) => e.applied).length,
    skippedUpcomingCount: upcoming.filter((e) => !e.applied).length,
  };
}

function datesOverlap(a: AirspaceEventInfo, b: AirspaceEventInfo): boolean {
  return a.startDateIso <= b.endDateIso && b.startDateIso <= a.endDateIso;
}

export function getAllAirspaceEvents(): AirspaceEventInfo[] {
  const live = getLiveAirspaceEvents();
  // A live CAA notice at the same sector and dates supersedes the curated (partly rule-guessed) entry.
  const curated = getAllCuratedEvents(2021, 2027).filter(
    (c) => !live.some((l) => l.sectorId && l.sectorId === c.sectorId && datesOverlap(l, c))
  );
  return [...getCustomAirspaceEvents(), ...withMeasuredImpact([...live, ...curated])];
}

let impactCache = new WeakMap<AirspaceEventInfo, AirspaceEventInfo>();
function withMeasuredImpact(events: AirspaceEventInfo[]): AirspaceEventInfo[] {
  return events.map((ev) => {
    const hit = impactCache.get(ev);
    if (hit) return hit;
    const imp = getEventImpact(ev);
    const out: AirspaceEventInfo = {
      ...ev,
      measuredSectorLift: imp.cls === 'unmeasured' ? null : imp.sectorLift,
      measuredCloseInLift: imp.closeInLift,
      impactLabel: imp.label,
    };
    impactCache.set(ev, out);
    return out;
  });
}

function getOrBuildRegionalIntensityIndex(): Map<string, number> {
  if (regionalIntensityIndexCache) return regionalIntensityIndexCache;
  const idx = new Map<string, number>();
  for (const ev of getAllAirspaceEvents()) {
    let cur = ev.startDateIso;
    let safety = 0;
    while (cur <= ev.endDateIso && safety < 60) {
      safety += 1;
      for (let h = ev.startHourUtc; h <= ev.endHourUtc; h++) {
        const key = `${ev.region}|${cur}|${h}`;
        const prev = idx.get(key) ?? 0;
        // Combine overlapping events in the same region sub-additively up to 1.0
        const combined = Math.min(1, Math.max(prev, ev.regionalWeight) + Math.min(prev, ev.regionalWeight) * 0.25);
        idx.set(key, combined);
      }
      cur = addDaysIso(cur, 1);
    }
  }
  regionalIntensityIndexCache = idx;
  return idx;
}

export function getEventsForDateAndHour(params: {
  dateIso: string;
  hourUtc?: number;
  region?: UkSector['region'];
  sectorId?: string;
}): AirspaceEventInfo[] {
  const { dateIso, hourUtc, region, sectorId } = params;
  return getAllAirspaceEvents().filter((ev) => {
    if (dateIso < ev.startDateIso || dateIso > ev.endDateIso) return false;
    if (hourUtc !== undefined && (hourUtc < ev.startHourUtc || hourUtc > ev.endHourUtc)) return false;
    if (sectorId) {
      if (ev.sectorId === sectorId) return true;
      return ev.region === region && ev.regionalWeight >= 0.72;
    }
    if (region && ev.region !== region) return false;
    return true;
  });
}

export function getRegionalEventIntensity(region: string, dateIso: string, hourUtc: number): number {
  return getOrBuildRegionalIntensityIndex().get(`${region}|${dateIso}|${hourUtc}`) ?? 0;
}

export function getUpcomingUkEvents(fromDateIso: string, limit = 8): AirspaceEventInfo[] {
  return getAllAirspaceEvents()
    .filter((ev) => ev.endDateIso >= fromDateIso)
    .sort((a, b) => (a.startDateIso < b.startDateIso ? -1 : a.startDateIso > b.startDateIso ? 1 : 0))
    .slice(0, limit);
}
