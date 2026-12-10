// Measured local effect of UK aviation events on low-level traffic.
//
// Source: event study on adsb.lol readsb heatmaps (scripts/event-study/, results in
// data/event_impact_study.json), run Dec 2026. For each event day in 2024-2026 we counted the
// distinct aircraft below 5,000 ft and under 165 kt seen within 3, 5, 10 and 20 nm of the venue
// between 09 and 17 UTC, normalised by the count in a 30-50 nm ring around it (same weather, same
// receiver coverage), and compared with the same weekday 1-3 weeks either side. Medians with
// bootstrap 90% intervals.
//
// Forecast sector scores count aircraft within 25 nm, so the 20 nm figures are the ones applied.
// Events we could not measure get no effect, rather than a guess.

import type { AirspaceEventInfo } from '../shared/ukAirspace.ts';

export type EventImpactClass = 'helicopter-event' | 'big-military-show' | 'fly-in' | 'airshow' | 'unmeasured';

export interface EventImpact {
  cls: EventImpactClass;
  /** Fractional change in sector traffic (25 nm scale) while the event runs: 0.08 = +8%. */
  sectorLift: number;
  /** The same within 5 nm of the venue, for the briefing text. */
  closeInLift: number | null;
  /** Bootstrap 90% interval of sectorLift. */
  ci90: [number, number] | null;
  sampleDays: number;
  label: string;
}

// From data/event_impact_study.json (20 nm and 5 nm rings, 2024-2026).
export const MEASURED_EVENT_IMPACT: Record<Exclude<EventImpactClass, 'unmeasured'>, Omit<EventImpact, 'cls'>> = {
  'helicopter-event': {
    sectorLift: 0.09, closeInLift: 0.73, ci90: [-0.05, 0.14], sampleDays: 21,
    label: 'Helicopter shuttle event (measured at Glastonbury and Silverstone)',
  },
  'big-military-show': {
    sectorLift: -0.06, closeInLift: -0.11, ci90: [-0.12, -0.03], sampleDays: 25,
    label: 'Large military airshow RA(T) (measured at RIAT and Farnborough): pushes GA away',
  },
  'fly-in': {
    sectorLift: 0.08, closeInLift: 0.05, ci90: [-0.01, 0.13], sampleDays: 51,
    label: 'GA fly-in (measured at Sywell, Popham, Compton Abbas and Kemble)',
  },
  airshow: {
    sectorLift: 0.01, closeInLift: -0.01, ci90: [-0.04, 0.04], sampleDays: 34,
    label: 'Airshow (measured at Duxford, Old Warden and Cosford): no detectable change',
  },
};

const HELI_EVENT_IDS = ['glastonbury-rat-', 'silverstone-f1-'];
const BIG_MILITARY_IDS = ['riat-fairford-', 'farnborough-airshow-'];

export function classifyEventImpact(ev: AirspaceEventInfo): EventImpactClass {
  if (HELI_EVENT_IDS.some((p) => ev.id.startsWith(p))) return 'helicopter-event';
  if (BIG_MILITARY_IDS.some((p) => ev.id.startsWith(p))) return 'big-military-show';
  if (ev.type === 'Fly-In') return 'fly-in';
  if (ev.type === 'Airshow') return 'airshow';
  // Military exercises, VIP helicopter RA(T)s other than the two measured, and live ground-event or
  // helicopter-corridor notices have no measurement behind them.
  return 'unmeasured';
}

export function getEventImpact(ev: AirspaceEventInfo): EventImpact {
  const cls = classifyEventImpact(ev);
  if (cls === 'unmeasured') {
    return { cls, sectorLift: 0, closeInLift: null, ci90: null, sampleDays: 0, label: 'No measured effect on traffic' };
  }
  return { cls, ...MEASURED_EVENT_IMPACT[cls] };
}

export function formatLift(x: number): string {
  const p = Math.round(x * 100);
  return `${p >= 0 ? '+' : ''}${p}%`;
}
