// Event study analysis: npx tsx scripts/event-study/analyse.ts -> data/event_impact_study.json
import fs from 'node:fs';
const rows = fs.readFileSync(new URL('../../data/event_impact_study_counts.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.venues);
const byVD = new Map<string, any>();
for (const r of rows) for (const [v, x] of Object.entries<any>(r.venues)) byVD.set(`${v}|${r.date}`, x);
const addDays = (iso: string, d: number) => { const t = new Date(`${iso}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10); };
const med = (a: number[]) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };
function boot(a: number[], n = 2000) { const m: number[] = []; let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647); for (let i = 0; i < n; i++) m.push(med(a.map(() => a[Math.floor(rnd() * a.length)]))); m.sort((x, y) => x - y); return [m[Math.floor(n * 0.05)], m[Math.floor(n * 0.95)]]; }
const pct = (x: number) => `${x >= 0 ? '+' : ''}${(100 * (Math.exp(x) - 1)).toFixed(0)}%`;
const GROUPS: Record<string, string[]> = {
  'Airfield airshows (Duxford, Old Warden, Cosford)': ['duxford', 'oldwarden', 'cosford'],
  'Big military shows (RIAT, Farnborough)': ['fairford', 'farnborough'],
  'Fly-ins (Sywell, Popham, Compton, Kemble)': ['sywell', 'popham', 'compton', 'kemble'],
  'Helicopter events (Glastonbury, Silverstone)': ['glastonbury', 'silverstone'],
};
const res: any = {};
for (const ring of ['r3', 'r5', 'r10', 'r20']) {
  console.log(`--- ring ${ring}`);
  for (const [g, vs] of Object.entries(GROUPS)) {
    const l: number[] = []; const abs: number[] = []; const base: number[] = [];
    for (const [k, x] of byVD) {
      const [v, d] = k.split('|'); if (!x.event || !vs.includes(v)) continue;
      const ctl = [-3, -2, -1, 1, 2, 3].map((w) => byVD.get(`${v}|${addDays(d, 7 * w)}`)).filter((c) => c && !c.event && c.anHex > 20);
      if (ctl.length < 3 || x.anHex < 20) continue;
      const rc = med(ctl.map((c) => (c[ring] + 0.5) / c.anHex));
      l.push(Math.log((x[ring] + 0.5) / (rc * x.anHex)));
      abs.push(x[ring] - rc * x.anHex); base.push(rc * x.anHex);
    }
    if (l.length < 4) continue;
    const [lo, hi] = boot(l);
    console.log(`${g.padEnd(50)} n=${String(l.length).padStart(3)} lift ${pct(med(l)).padStart(5)} (90% CI ${pct(lo)}..${pct(hi)}) | expected ${med(base).toFixed(1)} aircraft/day, extra ${med(abs).toFixed(1)}`);
    (res[g] ??= {})[ring] = { n: l.length, lift: Math.exp(med(l)) - 1, lo: Math.exp(lo) - 1, hi: Math.exp(hi) - 1, base: med(base), extra: med(abs) };
  }
}
console.log('--- per venue, 5 nm');
for (const v of new Set([...byVD.keys()].map((k) => k.split('|')[0]))) {
  const l: number[] = [];
  for (const [k, x] of byVD) { const [vv, d] = k.split('|'); if (vv !== v || !x.event) continue; const ctl = [-3, -2, -1, 1, 2, 3].map((w) => byVD.get(`${v}|${addDays(d, 7 * w)}`)).filter((c) => c && !c.event && c.anHex > 20); if (ctl.length < 3) continue; l.push(Math.log((x.r5 + 0.5) / (med(ctl.map((c) => (c.r5 + 0.5) / c.anHex)) * x.anHex))); }
  console.log(v.padEnd(12), 'n', l.length, 'median', pct(med(l)));
}
fs.writeFileSync(new URL('../../data/event_impact_study.json', import.meta.url), JSON.stringify({ method: 'Distinct aircraft <5,000 ft, <165 kt, 09-17Z, within 3/5/10/20 nm of venue, divided by count in 30-50 nm ring; event day vs median of same weekday +-1..3 weeks; 2024-2026; median lift with bootstrap 90% CI. Run Dec 2026 on adsb.lol globe_history heatmaps.', groups: res }, null, 1) + '\n');
