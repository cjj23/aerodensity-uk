// Browser stand-in for node:fs used by the standalone (no-server) build.
// Bundled data files are served from memory; writes to /tmp go to localStorage.
import adsbCsv from '../../data/uk_adsb_empirical_2023_2026.csv?raw';
import airspaceJson from '../../data/uk_lower_airspace_5000ft.json?raw';
import pretrainedModelJson from '../../data/pretrained_model.json?raw';

const BUNDLED: Record<string, string> = {
  'data/uk_adsb_empirical_2023_2026.csv': adsbCsv,
  'data/uk_lower_airspace_5000ft.json': airspaceJson,
  'data/pretrained_model.json': pretrainedModelJson,
};

function bundled(p: string): string | undefined {
  const key = Object.keys(BUNDLED).find((k) => String(p).endsWith(k));
  return key ? BUNDLED[key] : undefined;
}

const LS_PREFIX = 'aerodensity-fs:';

function lsGet(p: string): string | null {
  try {
    return window.localStorage.getItem(LS_PREFIX + p);
  } catch {
    return null;
  }
}

export function existsSync(p: string): boolean {
  return bundled(p) !== undefined || lsGet(p) !== null;
}

export function readFileSync(p: string): string {
  const b = bundled(p);
  if (b !== undefined) return b;
  const v = lsGet(p);
  if (v === null) throw new Error(`ENOENT: ${p}`);
  return v;
}

export function writeFileSync(p: string, data: string): void {
  // Large payloads (e.g. the 5-year weather archive) may exceed quota; callers treat this as non-fatal.
  window.localStorage.setItem(LS_PREFIX + p, String(data));
}

export function unlinkSync(p: string): void {
  try {
    window.localStorage.removeItem(LS_PREFIX + p);
  } catch {
    /* ignore */
  }
}

export default { existsSync, readFileSync, writeFileSync, unlinkSync };
