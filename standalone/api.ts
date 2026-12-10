// Runs the AeroDensity "server" inside the browser: intercepts fetch('/api/...')
// and answers it with the same modules server.ts uses. No backend needed.
import {
  AdsbValidationError,
  clearAdsbDataset,
  generateSampleEmpiricalAdsbCsv,
  ingestAdsbDataset,
} from '../src/server/adsbIngestion.ts';
import { generateAiBriefing } from '../src/server/briefingService.ts';
import { findHistoricalAnalogs, generateNextDayForecast } from '../src/server/forecastModel.ts';
import {
  addCustomAirspaceEvent,
  deleteCustomAirspaceEvent,
  getCustomAirspaceEvents,
  getEventsForDateAndHour,
  getUpcomingUkEvents,
} from '../src/server/ukEventsService.ts';
import { getUsageSummary, recordForecastRun } from '../src/server/usageTracker.ts';
import { getHistorical5YrWeather, getTargetTomorrowUtc } from '../src/server/weatherService.ts';
import airspaceJson from '../data/uk_lower_airspace_5000ft.json?raw';

type Body = Record<string, any>;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

function modelConfig(c: Body | undefined) {
  return {
    modelType: c?.modelType === 'ridge' || c?.modelType === 'gbdt' || c?.modelType === 'ensemble' ? c.modelType : undefined,
    trainingYears: typeof c?.trainingYears === 'number' ? c.trainingYears : undefined,
    ridgeAlpha: typeof c?.ridgeAlpha === 'number' ? c.ridgeAlpha : undefined,
    peakSurgeWeight: typeof c?.peakSurgeWeight === 'number' ? c.peakSurgeWeight : undefined,
    includeWeekendInteraction:
      typeof c?.includeWeekendInteraction === 'boolean' ? c.includeWeekendInteraction : undefined,
  };
}

async function sampleCsv(): Promise<string> {
  const archive = await getHistorical5YrWeather();
  return generateSampleEmpiricalAdsbCsv(archive.records);
}

async function handle(method: string, url: URL, body: Body): Promise<Response> {
  const p = url.pathname;
  const q = url.searchParams;

  if (method === 'GET' && p === '/api/health') return json({ ok: true, timestamp: new Date().toISOString() });
  if (method === 'GET' && p === '/api/airspace')
    return new Response(airspaceJson, { headers: { 'Content-Type': 'application/json' } });
  if (method === 'GET' && p === '/api/forecast') {
    const payload = await generateNextDayForecast();
    recordForecastRun(false);
    return json(payload);
  }
  if (method === 'GET' && p === '/api/briefing') {
    const sectorId = q.get('sectorId') ?? 'bov-cor';
    const h = Number(q.get('hourUtc') ?? 12);
    const hourUtc = Number.isFinite(h) ? Math.max(0, Math.min(23, Math.round(h))) : 12;
    const forecast = await generateNextDayForecast();
    const briefing = await generateAiBriefing(forecast, sectorId, hourUtc);
    return json({ briefing, usage: getUsageSummary() });
  }
  if (method === 'GET' && p === '/api/usage') return json(getUsageSummary());
  if (method === 'GET' && p === '/api/analogs') {
    const h = Number(q.get('hourUtc') ?? 12);
    return json(await findHistoricalAnalogs(q.get('sectorId') ?? 'egtb', Number.isFinite(h) ? h : 12));
  }
  if (method === 'GET' && p === '/api/events') {
    const tomorrow = getTargetTomorrowUtc();
    return json({
      targetDateIso: tomorrow.dateIso,
      activeTargetDateEvents: getEventsForDateAndHour({ dateIso: tomorrow.dateIso }),
      upcomingUkEvents: getUpcomingUkEvents(tomorrow.dateIso, 12),
      customEvents: getCustomAirspaceEvents(),
    });
  }
  if (method === 'POST' && p === '/api/events') {
    const { title, type, sectorId, startDateIso, endDateIso, startHourUtc, endHourUtc, notamRef, congestionDeltaPts, summary } = body;
    if (typeof title !== 'string' || !title.trim()) return json({ error: 'Event or NOTAM title is required.' }, 400);
    const validTypes = ['Airshow', 'Fly-In', 'RA(T) NOTAM', 'Military Exercise'];
    const tomorrow = getTargetTomorrowUtc();
    addCustomAirspaceEvent({
      title,
      type: validTypes.includes(type) ? type : 'RA(T) NOTAM',
      sectorId: typeof sectorId === 'string' ? sectorId : 'egtb',
      startDateIso: typeof startDateIso === 'string' && startDateIso ? startDateIso : tomorrow.dateIso,
      endDateIso: typeof endDateIso === 'string' && endDateIso ? endDateIso : undefined,
      startHourUtc: typeof startHourUtc === 'number' ? startHourUtc : 8,
      endHourUtc: typeof endHourUtc === 'number' ? endHourUtc : 17,
      notamRef: typeof notamRef === 'string' ? notamRef : undefined,
      congestionDeltaPts: typeof congestionDeltaPts === 'number' ? congestionDeltaPts : 18,
      summary: typeof summary === 'string' ? summary : undefined,
    });
    return json(await generateNextDayForecast(undefined, true));
  }
  if (method === 'DELETE' && p.startsWith('/api/events/')) {
    deleteCustomAirspaceEvent(decodeURIComponent(p.slice('/api/events/'.length)));
    return json(await generateNextDayForecast(undefined, true));
  }
  if (method === 'POST' && p === '/api/model/train') return json(await generateNextDayForecast(modelConfig(body), true));
  if (method === 'GET' && p === '/api/adsb/sample.csv')
    return new Response(await sampleCsv(), { headers: { 'Content-Type': 'text/csv' } });
  if (method === 'POST' && p === '/api/adsb/upload') {
    if (typeof body.content !== 'string' || !body.content.trim())
      return json({ error: 'Dataset file content is required.' }, 400);
    const name = typeof body.filename === 'string' && body.filename.trim() ? body.filename.trim() : 'uk-adsb.csv';
    try {
      ingestAdsbDataset(name, body.content);
    } catch (e) {
      if (e instanceof AdsbValidationError) return json({ error: e.message }, 400);
      throw e;
    }
    return json(await generateNextDayForecast(modelConfig(body.config), true));
  }
  if (method === 'DELETE' && p === '/api/adsb/dataset') {
    clearAdsbDataset();
    return json(await generateNextDayForecast(modelConfig(body), true));
  }
  return json({ error: `Not available in the standalone version: ${method} ${p}` }, 404);
}

const nativeFetch = window.fetch.bind(window);

window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!raw.startsWith('/api/')) return nativeFetch(input as RequestInfo, init);
  const url = new URL(raw, 'http://standalone.local');
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  let body: Body = {};
  if (typeof init?.body === 'string' && init.body) {
    try {
      body = JSON.parse(init.body);
    } catch {
      body = {};
    }
  }
  try {
    return await handle(method, url, body);
  } catch (err) {
    console.error('Standalone API error', method, url.pathname, err);
    return json({ error: 'Request failed in the standalone build.' }, 500);
  }
};

// <a href="/api/adsb/sample.csv" download> links can't hit a server, so build the file locally.
document.addEventListener(
  'click',
  (ev) => {
    const a = (ev.target as Element | null)?.closest?.('a[href^="/api/"]') as HTMLAnchorElement | null;
    if (!a) return;
    ev.preventDefault();
    const href = a.getAttribute('href')!;
    void window.fetch(href).then(async (res) => {
      const blob = await res.blob();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = a.getAttribute('download') || href.split('/').pop() || 'download';
      document.body.appendChild(link);
      link.click();
      setTimeout(() => {
        URL.revokeObjectURL(link.href);
        link.remove();
      }, 1000);
    });
  },
  true
);
