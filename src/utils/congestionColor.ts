import type { FlightCategory, UkSector } from '../shared/ukAirspace';

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

const RAMP_STOPS: Array<{ stop: number; color: RgbColor }> = [
  { stop: 0.0, color: { r: 16, g: 185, b: 129 } },  // #10B981 Emerald (Low)
  { stop: 0.30, color: { r: 132, g: 204, b: 22 } }, // #84CC16 Lime
  { stop: 0.55, color: { r: 245, g: 158, b: 11 } }, // #F59E0B Amber (Moderate)
  { stop: 0.78, color: { r: 249, g: 115, b: 22 } }, // #F97316 Orange (High)
  { stop: 1.0, color: { r: 239, g: 68, b: 68 } },   // #EF4444 Crimson Red (Severe)
];

export function scoreToRgb(score: number): RgbColor {
  const t = Math.max(0, Math.min(1, score / 100));
  for (let i = 0; i < RAMP_STOPS.length - 1; i++) {
    const a = RAMP_STOPS[i];
    const b = RAMP_STOPS[i + 1];
    if (t >= a.stop && t <= b.stop) {
      const localT = (t - a.stop) / Math.max(1e-6, b.stop - a.stop);
      return {
        r: Math.round(a.color.r + (b.color.r - a.color.r) * localT),
        g: Math.round(a.color.g + (b.color.g - a.color.g) * localT),
        b: Math.round(a.color.b + (b.color.b - a.color.b) * localT),
      };
    }
  }
  return RAMP_STOPS[RAMP_STOPS.length - 1].color;
}

export function scoreToHex(score: number): string {
  const { r, g, b } = scoreToRgb(score);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

export function scoreToTextClass(score: number): string {
  if (score >= 76) return 'text-red-400';
  if (score >= 52) return 'text-orange-400';
  if (score >= 28) return 'text-amber-400';
  return 'text-emerald-400';
}

export function flightCategoryStyle(cat: FlightCategory): {
  label: string;
  textClass: string;
  symbol: string;
} {
  switch (cat) {
    case 'VMC':
      return { label: 'VMC · Good VFR', textClass: 'text-emerald-400', symbol: '●' };
    case 'MVFR':
      return { label: 'MVFR · Marginal', textClass: 'text-amber-400', symbol: '▲' };
    case 'IMC':
      return { label: 'IMC · Below Minima', textClass: 'text-red-400', symbol: '✖' };
  }
}

export function haversineNm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R_NM = 3440.065;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R_NM * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function findNearestSector(lat: number, lng: number, sectors: UkSector[]): UkSector | null {
  let best: UkSector | null = null;
  let bestDist = Infinity;
  for (const s of sectors) {
    const d = haversineNm(lat, lng, s.lat, s.lng);
    if (d < bestDist) {
      bestDist = d;
      best = s;
    }
  }
  return best;
}

export function formatLatLngAviation(lat: number, lng: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(3)}°${ns}  ${Math.abs(lng).toFixed(3).padStart(7, '0')}°${ew}`;
}
