// Airprox risk layer: turns the traffic forecast into an expected rate of low-level GA airproxes per ~18 nm cell.
//
// Static inputs (data/airprox_risk_grid.json, built by scripts/build-airprox-risk-grid.py):
//   per cell, 2025 ADS-B traffic at each synoptic hour (e) and an airprox propensity (f) from UK Airprox Board
//   records 2014-25, i.e. how many more (or fewer) airproxes the cell had than its traffic explains.
// At run time each cell takes the forecast congestion score of its nearest sector, relative to that region's
// usual level, to scale its traffic. Then
//   rate = K * traffic^b * f * hourMultiplier * monthMultiplier      (expected airproxes per hour)
// Airproxes involving gliders are left out for now: ADS-B traffic has no FLARM gliders in it.
import riskGrid from '../../data/airprox_risk_grid.json';
import type { SectorHourForecast, UkSector } from '../shared/ukAirspace';

interface RiskGridFile {
  meta: {
    trafficExponent: number;
    K: number;
    expectedPerYear: number;
    synopticHours: number[];
    hourMultiplier: number[];
    monthMultiplier: number[];
    typicalPerDayByMonth: number[];
    cellSizeDeg: [number, number];
    airproxesUsed: number;
    years: number;
    gliderAirproxesExcluded: number;
    validation: string;
  };
  climAnnual: Record<string, number[]>;
  cells: Array<{ lat: number; lon: number; e: number[]; f: number }>;
}

const GRID = riskGrid as unknown as RiskGridFile;

export type AirproxRiskLevel = 'Low' | 'Moderate' | 'High' | 'Severe';

export interface AirproxRiskCell {
  lat: number;
  lon: number;
  latSpan: number;
  lonSpan: number;
  ratePerHour: number; // expected airproxes per hour in this cell
  relative: number; // rate vs the average daytime cell-hour (1 = average)
  level: AirproxRiskLevel;
  propensity: number; // f: local factor beyond traffic
  sectorName: string;
}

export interface AirproxRiskSummary {
  cells: AirproxRiskCell[];
  expectedThisHour: number; // UK total, selected hour
  expectedDay: number; // UK total, whole target day
  typicalDay: number; // UK total on a typical day in the target month
  topCells: AirproxRiskCell[]; // highest-rate cells at the selected hour
  meta: RiskGridFile['meta'];
}

// Must match generateNextDayForecast's per-sector scaling in src/server/forecastModel.ts
export function sectorMultiplier(s: UkSector): number {
  return 0.62 + 0.48 * s.baseTrafficWeight + 0.16 * s.tmaPinchFactor;
}

// Interpolate a synoptic-hour series (06..21Z) to an hour of the day; 0 outside that window.
function atHour(series: number[], hour: number): number {
  const hrs = GRID.meta.synopticHours;
  if (hour < hrs[0] || hour > hrs[hrs.length - 1]) return 0;
  for (let i = 0; i < hrs.length - 1; i++) {
    if (hour <= hrs[i + 1]) {
      const t = (hour - hrs[i]) / (hrs[i + 1] - hrs[i]);
      return series[i] + t * (series[i + 1] - series[i]);
    }
  }
  return series[series.length - 1];
}

// Average daytime cell-hour rate (12 flying hours a day), used to express cell rates as a relative index.
const REF_RATE = GRID.meta.expectedPerYear / (GRID.cells.length * 365 * 12);

export function riskLevel(relative: number): AirproxRiskLevel {
  if (relative >= 5) return 'Severe';
  if (relative >= 2) return 'High';
  if (relative >= 0.5) return 'Moderate';
  return 'Low';
}

export function riskLevelColor(level: AirproxRiskLevel, alpha = 1): string {
  const rgb = { Low: '56, 189, 248', Moderate: '250, 204, 21', High: '249, 115, 22', Severe: '239, 68, 68' }[level];
  return `rgba(${rgb}, ${alpha})`;
}

function nearestSector(sectors: UkSector[], lat: number, lon: number): UkSector | undefined {
  const c = Math.cos((lat * Math.PI) / 180);
  let best: UkSector | undefined;
  let bestD = Infinity;
  for (const s of sectors) {
    const d = (s.lat - lat) ** 2 + ((s.lng - lon) * c) ** 2;
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

export function computeAirproxRisk(
  sectors: UkSector[],
  sectorForecasts: Record<string, SectorHourForecast[]>,
  selectedHourUtc: number,
  targetDateIso: string
): AirproxRiskSummary {
  const { K, trafficExponent: b, hourMultiplier, monthMultiplier, cellSizeDeg } = GRID.meta;
  const month = Number(targetDateIso.slice(5, 7)) || 1;
  const mMult = monthMultiplier[month - 1] ?? 1;

  const rateAt = (cell: RiskGridFile['cells'][number], sector: UkSector, hour: number): number => {
    const clim = GRID.climAnnual[sector.region];
    const e = atHour(cell.e, hour);
    const climH = clim ? atHour(clim, hour) : 0;
    const hMult = atHour(hourMultiplier, hour);
    if (e <= 0 || climH <= 0 || hMult <= 0) return 0;
    const score = sectorForecasts[sector.id]?.[hour]?.bands.all.congestionScore;
    if (score === undefined) return 0;
    const traffic = (e * score) / (sectorMultiplier(sector) * climH);
    return K * Math.pow(traffic, b) * cell.f * hMult * mMult;
  };

  let expectedThisHour = 0;
  let expectedDay = 0;
  const cells: AirproxRiskCell[] = [];
  for (const cell of GRID.cells) {
    const sector = nearestSector(sectors, cell.lat, cell.lon);
    if (!sector) continue;
    const rate = rateAt(cell, sector, selectedHourUtc);
    for (let h = 0; h < 24; h++) expectedDay += h === selectedHourUtc ? rate : rateAt(cell, sector, h);
    expectedThisHour += rate;
    const relative = rate / REF_RATE;
    cells.push({
      lat: cell.lat,
      lon: cell.lon,
      latSpan: cellSizeDeg[0],
      lonSpan: cellSizeDeg[1],
      ratePerHour: rate,
      relative,
      level: riskLevel(relative),
      propensity: cell.f,
      sectorName: sector.name,
    });
  }

  const topCells = [...cells].sort((x, y) => y.ratePerHour - x.ratePerHour).filter((c) => c.ratePerHour > 0).slice(0, 5);
  return {
    cells,
    expectedThisHour,
    expectedDay,
    typicalDay: GRID.meta.typicalPerDayByMonth[month - 1] ?? 0,
    topCells,
    meta: GRID.meta,
  };
}

// Draw risk cells as translucent tiles; `project` maps lat/lng to canvas pixels. Low cells are left clear.
export function drawAirproxRiskCells(
  ctx: CanvasRenderingContext2D,
  cells: AirproxRiskCell[],
  project: (lat: number, lng: number) => { x: number; y: number }
): void {
  ctx.save();
  for (const c of cells) {
    if (c.level === 'Low') continue;
    const a = project(c.lat + c.latSpan / 2, c.lon - c.lonSpan / 2);
    const b = project(c.lat - c.latSpan / 2, c.lon + c.lonSpan / 2);
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    const alpha = c.level === 'Severe' ? 0.5 : c.level === 'High' ? 0.38 : 0.2;
    ctx.fillStyle = riskLevelColor(c.level, alpha);
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = riskLevelColor(c.level, Math.min(0.9, alpha + 0.3));
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }
  ctx.restore();
}
