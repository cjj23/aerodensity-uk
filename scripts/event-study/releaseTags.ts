import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
export { locateHeatmapFiles, vread } from './heatmapArchive.ts';
import type { ReleaseTagEntry } from './heatmapArchive.ts';

// Lists archive days from git tags and finds release assets by probing, so no GitHub API token is needed.
const CACHE = '/tmp/aerodensity_event_study_tags.json';
export async function loadOrFetchReleaseIndex(): Promise<Record<string, ReleaseTagEntry>> {
  if (fs.existsSync(CACHE)) return JSON.parse(fs.readFileSync(CACHE, 'utf8'));
  const byDate: Record<string, ReleaseTagEntry> = {};
  for (const y of [2023, 2024, 2025, 2026]) {
    const repo = `adsblol/globe_history_${y}`;
    const out = execFileSync('git', ['ls-remote', '--tags', `https://github.com/${repo}`], { encoding: 'utf8', maxBuffer: 64 << 20 });
    for (const line of out.split('\n')) {
      const tag = line.split('refs/tags/')[1];
      if (!tag || tag.endsWith('^{}') || tag.includes('tmp')) continue;
      const m = /^v(\d{4})\.(\d{2})\.(\d{2})-planes-readsb-(.+)$/.exec(tag);
      if (!m) continue;
      const d = `${m[1]}-${m[2]}-${m[3]}`;
      const prio = m[4] === 'prod-0' ? 0 : m[4].startsWith('prod') ? 1 : m[4].startsWith('staging') ? 2 : 3;
      if (!byDate[d] || prio < byDate[d].prio) byDate[d] = { repo, tag, prio };
    }
  }
  fs.writeFileSync(CACHE, JSON.stringify(byDate));
  return byDate;
}

async function probe(url: string): Promise<{ size: number; cdnUrl: string } | null> {
  for (let a = 0; a < 4; a++) {
    try {
      const r = await fetch(url, { headers: { Range: 'bytes=0-0' }, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      await r.arrayBuffer();
      if (r.status === 404) return null;
      const cr = r.headers.get('content-range');
      if (r.status === 206 && cr) return { size: Number(cr.split('/')[1]), cdnUrl: r.url };
    } catch {}
    await new Promise((res) => setTimeout(res, 800 * (a + 1)));
  }
  throw new Error('probe failed ' + url);
}

export async function getReleaseParts(entry: ReleaseTagEntry) {
  const base = `https://github.com/${entry.repo}/releases/download/${entry.tag}/${entry.tag}`;
  const parts: any[] = [];
  let cum = 0;
  const single = await probe(`${base}.tar`);
  const names = single ? ['tar'] : ['tar.aa', 'tar.ab', 'tar.ac', 'tar.ad', 'tar.ae', 'tar.af'];
  for (const s of names) {
    const p = s === 'tar' ? single : await probe(`${base}.${s}`);
    if (!p) break;
    parts.push({ name: s, size: p.size, start: cum, end: cum + p.size, cdnUrl: p.cdnUrl });
    cum += p.size;
  }
  if (!parts.length) throw new Error('no parts ' + entry.tag);
  return { parts, totalSize: cum };
}
