import { GoogleGenAI } from '@google/genai';
import type { ForecastResponse, SectorHourForecast } from '../shared/ukAirspace.ts';
import { recordLlmUsage } from './usageTracker.ts';

export interface AiBriefingResult {
  targetDateIso: string;
  hourUtc: number;
  sectorId: string;
  sectorName: string;
  source: 'gemini-ai' | 'local-fallback';
  model: string;
  summary: string;
  recommendations: string[];
  callTokens: number;
  callCostUsd: number;
  generatedAtIso: string;
}

function resolveSectorHour(
  forecast: ForecastResponse,
  sectorId: string,
  hourUtc: number
): {
  sectorName: string;
  icaoOrCode: string;
  region: string;
  series: SectorHourForecast[];
  hourData: SectorHourForecast;
} {
  const sector = forecast.sectors.find((s) => s.id === sectorId) ?? forecast.sectors[0];
  const series = forecast.sectorForecasts[sector.id] ?? [];
  const hourData =
    series.find((h) => h.hourUtc === hourUtc) ?? series[Math.min(12, Math.max(0, series.length - 1))];
  return {
    sectorName: sector.name,
    icaoOrCode: sector.icaoOrCode,
    region: sector.region,
    series,
    hourData,
  };
}

function buildLocalFallbackBriefing(
  forecast: ForecastResponse,
  sectorId: string,
  hourUtc: number
): AiBriefingResult {
  const { sectorName, icaoOrCode, series, hourData } = resolveSectorHour(forecast, sectorId, hourUtc);
  const allBand = hourData.bands.all;

  const peakHour = [...series].sort(
    (a, b) => b.bands.all.congestionScore - a.bands.all.congestionScore
  )[0];
  const quieterHours = series
    .filter((h) => h.hourUtc >= 8 && h.hourUtc <= 18 && h.bands.all.congestionScore < allBand.congestionScore)
    .sort((a, b) => a.bands.all.congestionScore - b.bands.all.congestionScore)
    .slice(0, 2)
    .map((h) => `${String(h.hourUtc).padStart(2, '0')}:00Z`);

  const summary =
    `${sectorName} (${icaoOrCode}) is forecast at ${Math.round(allBand.congestionScore)}/100 ` +
    `(${hourData.flightCategory}, ${allBand.projectedAircraft} ac/25nm, 90% CI ${allBand.projectedAircraftLow}–${allBand.projectedAircraftHigh}) ` +
    `at ${String(hourUtc).padStart(2, '0')}:00 UTC. Peak congestion hits ${Math.round(peakHour.bands.all.congestionScore)}/100 at ${String(peakHour.hourUtc).padStart(2, '0')}:00 UTC.`;

  const recommendations = [
    quieterHours.length > 0
      ? `Consider shifting VFR transit to quieter daytime slots (${quieterHours.join(' or ')}).`
      : 'Maintain heightened lookout and Traffic Service / Basic Service on LARS frequencies.',
    hourData.weather.gustKt >= 18
      ? `Surface gusts forecast at ${hourData.weather.gustKt} kt; verify crosswind limits.`
      : `Cloud base ${hourData.weather.cloudBaseFt.toLocaleString()} ft, visibility ${hourData.weather.visibilityKm} km.`,
  ];

  return {
    targetDateIso: forecast.targetDateIso,
    hourUtc,
    sectorId,
    sectorName,
    source: 'local-fallback',
    model: 'deterministic-briefing',
    summary,
    recommendations,
    callTokens: 0,
    callCostUsd: 0,
    generatedAtIso: new Date().toISOString(),
  };
}

export async function generateAiBriefing(
  forecast: ForecastResponse,
  sectorId: string,
  hourUtc: number
): Promise<AiBriefingResult> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return buildLocalFallbackBriefing(forecast, sectorId, hourUtc);
  }

  const { sectorName, icaoOrCode, region, hourData } = resolveSectorHour(forecast, sectorId, hourUtc);
  const allBand = hourData.bands.all;

  const topHotspots = forecast.sectors
    .map((s) => {
      const h = (forecast.sectorForecasts[s.id] ?? []).find((x) => x.hourUtc === hourUtc);
      return {
        name: s.name,
        idx: h?.bands.all.congestionScore ?? 0,
        cat: h?.flightCategory ?? 'VMC',
      };
    })
    .sort((a, b) => b.idx - a.idx)
    .slice(0, 3);

  const model = 'gemini-2.5-flash';
  const prompt = [
    `You are a UK General Aviation & low-altitude airspace briefer.`,
    `Summarize the next-day forecast (${forecast.targetDateIso} at ${String(hourUtc).padStart(2, '0')}:00 UTC) for ${sectorName} (${icaoOrCode}, ${region}).`,
    `Sector metrics: Congestion ${Math.round(allBand.congestionScore)}/100, Flight Category ${hourData.flightCategory}, Predicted Traffic ${allBand.projectedAircraft} ac/25nm (90% CI ${allBand.projectedAircraftLow}-${allBand.projectedAircraftHigh}).`,
    `Weather: Cloud base ${hourData.weather.cloudBaseFt} ft, Wind ${hourData.weather.windKt} kt (gusts ${hourData.weather.gustKt} kt), Vis ${hourData.weather.visibilityKm} km, Precip ${hourData.weather.precipMm} mm.`,
    `Top UK hotspots at this hour: ${topHotspots.map((h) => `${h.name} (${Math.round(h.idx)}/100 ${h.cat})`).join(', ')}.`,
    `Return valid JSON only with keys "summary" (2 concise sentences) and "recommendations" (array of 2 short actionable bullet strings).`,
  ].join('\n');

  try {
    const ai = new GoogleGenAI({ apiKey });
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: { responseMimeType: 'application/json' },
    });

    const { callTokens, callCostUsd } = recordLlmUsage(model, response.usageMetadata);
    const parsed = JSON.parse(response.text ?? '{}') as {
      summary?: string;
      recommendations?: string[];
    };

    const fallback = buildLocalFallbackBriefing(forecast, sectorId, hourUtc);
    return {
      ...fallback,
      source: 'gemini-ai',
      model,
      summary: typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim() : fallback.summary,
      recommendations:
        Array.isArray(parsed.recommendations) && parsed.recommendations.length > 0
          ? parsed.recommendations.slice(0, 3).map(String)
          : fallback.recommendations,
      callTokens,
      callCostUsd,
      generatedAtIso: new Date().toISOString(),
    };
  } catch (err) {
    console.warn('Gemini AI briefing failed, using deterministic fallback:', err);
    return buildLocalFallbackBriefing(forecast, sectorId, hourUtc);
  }
}
