import { type FormEvent, useEffect, useState } from 'react';
import { Calendar, Crosshair, Eye, History, Layers, Plus, Radio, ShieldAlert, ShieldCheck, Sparkles, Trash2, Volume2, VolumeX, Wind } from 'lucide-react';
import {
  ALTITUDE_BANDS,
  type AirspaceEventInfo,
  type AirspaceEventType,
  type AltitudeBandId,
  type CalendarDayStatus,
  type ForecastPolicyMode,
  type HistoricalAnalogSummary,
  type SectorHourForecast,
  type UkSector,
} from '../shared/ukAirspace';
import { flightCategoryStyle, scoreToHex, scoreToTextClass } from '../utils/congestionColor';
import { riskLevelColor, type AirproxRiskLevel, type AirproxRiskSummary } from '../utils/airproxRisk';

interface LeftBriefingPanelProps {
  sectors: UkSector[];
  sectorForecasts: Record<string, SectorHourForecast[]>;
  nominalSectorForecasts?: Record<string, SectorHourForecast[]>;
  policyMode?: ForecastPolicyMode;
  onChangePolicyMode?: (mode: ForecastPolicyMode) => void;
  selectedSectorId: string;
  onSelectSector: (sectorId: string) => void;
  selectedHourUtc: number;
  altitudeBand: AltitudeBandId;
  onChangeAltitudeBand: (band: AltitudeBandId) => void;
  showHeatmap: boolean;
  onToggleHeatmap: () => void;
  showAirfields: boolean;
  onToggleAirfields: () => void;
  showChokepoints: boolean;
  onToggleChokepoints: () => void;
  showLowerAirspace: boolean;
  onToggleLowerAirspace: () => void;
  showAirproxRisk?: boolean;
  onToggleAirproxRisk?: () => void;
  lightMap?: boolean;
  onToggleLightMap?: () => void;
  airproxRisk?: AirproxRiskSummary | null;
  onCenterSelectedSector: () => void;
  soundAlertsEnabled?: boolean;
  onToggleSoundAlerts?: () => void;
  onTestSoundAlert?: (level: 'high' | 'severe') => void;
  calendarStatus?: CalendarDayStatus;
  activeTargetDateEvents?: AirspaceEventInfo[];
  upcomingUkEvents?: AirspaceEventInfo[];
  onAddCustomEvent?: (input: {
    title: string;
    type: AirspaceEventType;
    sectorId: string;
    startHourUtc: number;
    endHourUtc: number;
    congestionDeltaPts: number;
    notamRef?: string;
  }) => Promise<void>;
  onDeleteCustomEvent?: (eventId: string) => Promise<void>;
  isUpdatingEvents?: boolean;
}

export function LeftBriefingPanel({
  sectors,
  sectorForecasts,
  nominalSectorForecasts,
  policyMode = 'jsp453',
  onChangePolicyMode,
  selectedSectorId,
  onSelectSector,
  selectedHourUtc,
  altitudeBand,
  onChangeAltitudeBand,
  showHeatmap,
  onToggleHeatmap,
  showAirfields,
  onToggleAirfields,
  showChokepoints,
  onToggleChokepoints,
  showLowerAirspace,
  onToggleLowerAirspace,
  showAirproxRisk = false,
  onToggleAirproxRisk,
  lightMap,
  onToggleLightMap,
  airproxRisk,
  onCenterSelectedSector,
  soundAlertsEnabled = true,
  onToggleSoundAlerts,
  onTestSoundAlert,
  calendarStatus,
  activeTargetDateEvents = [],
  upcomingUkEvents = [],
  onAddCustomEvent,
  onDeleteCustomEvent,
  isUpdatingEvents = false,
}: LeftBriefingPanelProps) {
  const sector = sectors.find((s) => s.id === selectedSectorId) ?? sectors[0];
  const hourlySeries = sectorForecasts[sector?.id ?? ''] ?? [];
  const current = hourlySeries[selectedHourUtc];
  const bandData = current?.bands[altitudeBand];
  const catStyle = current ? flightCategoryStyle(current.flightCategory) : null;

  const [analogs, setAnalogs] = useState<HistoricalAnalogSummary | null>(null);
  const [analogsLoading, setAnalogsLoading] = useState(false);

  const [aiBriefing, setAiBriefing] = useState<{
    source: 'gemini-ai' | 'local-fallback';
    model: string;
    summary: string;
    recommendations: string[];
    callTokens: number;
    callCostUsd: number;
  } | null>(null);
  const [sessionUsage, setSessionUsage] = useState<{
    totalTokens: number;
    estimatedCostUsd: number;
    llmCalls: number;
  } | null>(null);
  const [aiBriefingLoading, setAiBriefingLoading] = useState(false);

  const [showAddNotamForm, setShowAddNotamForm] = useState(false);
  const [newEventTitle, setNewEventTitle] = useState('');
  const [newEventType, setNewEventType] = useState<AirspaceEventType>('RA(T) NOTAM');
  const [newEventDelta, setNewEventDelta] = useState(20);

  const handleGenerateBriefing = async () => {
    if (!sector?.id) return;
    setAiBriefingLoading(true);
    try {
      const res = await fetch(
        `/api/briefing?sectorId=${encodeURIComponent(sector.id)}&hourUtc=${selectedHourUtc}`
      );
      if (res.ok) {
        const data = (await res.json()) as {
          briefing: NonNullable<typeof aiBriefing>;
          usage: NonNullable<typeof sessionUsage>;
        };
        setAiBriefing(data.briefing);
        setSessionUsage(data.usage);
      }
    } catch {
      // Ignore transient errors
    } finally {
      setAiBriefingLoading(false);
    }
  };

  const handleSubmitCustomEvent = async (e: FormEvent) => {
    e.preventDefault();
    if (!onAddCustomEvent || !sector || !newEventTitle.trim()) return;
    await onAddCustomEvent({
      title: newEventTitle.trim(),
      type: newEventType,
      sectorId: sector.id,
      startHourUtc: 8,
      endHourUtc: 17,
      congestionDeltaPts: newEventDelta,
    });
    setNewEventTitle('');
    setShowAddNotamForm(false);
  };

  useEffect(() => {
    if (!sector?.id) return;
    const controller = new AbortController();
    setAnalogsLoading(true);
    fetch(`/api/analogs?sectorId=${encodeURIComponent(sector.id)}&hourUtc=${selectedHourUtc}`, {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? (res.json() as Promise<HistoricalAnalogSummary>) : null))
      .then((payload) => {
        if (payload && !controller.signal.aborted) {
          setAnalogs(payload);
        }
      })
      .catch(() => {
        // Ignore aborted requests during rapid timeline scrubbing
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setAnalogsLoading(false);
        }
      });

    return () => controller.abort();
  }, [sector?.id, selectedHourUtc]);

  return (
    <aside className="w-full lg:w-[356px] shrink-0 bg-[#0B0F17] border-b lg:border-b-0 lg:border-r border-slate-800 flex flex-col overflow-y-auto">
      {/* Option 4: Forecast Policy & Confidence Display Switcher */}
      {onChangePolicyMode && (
        <div className="p-4 border-b border-slate-800 bg-[#0D131F]/80">
          <div className="flex items-center justify-between mb-2">
            <h2 className="font-display text-xs font-semibold tracking-wider uppercase text-slate-300">
              Forecast Policy & Confidence View
            </h2>
            <span className="font-mono-tabular text-[11px] text-slate-400">
              {policyMode === 'robust' ? '95th% Upper CI' : '50th% Nominal'}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => onChangePolicyMode('jsp453')}
              className={`px-2.5 py-2 text-left rounded border transition-colors ${
                policyMode === 'jsp453'
                  ? 'bg-cyan-500/15 border-cyan-500/70 text-cyan-200'
                  : 'bg-[#111827] border-slate-800 text-slate-300 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <ShieldCheck className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span>Expected (JSP 453)</span>
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">Nominal forecast · 78.1% prec</div>
            </button>
            <button
              type="button"
              onClick={() => onChangePolicyMode('robust')}
              className={`px-2.5 py-2 text-left rounded border transition-colors ${
                policyMode === 'robust'
                  ? 'bg-amber-500/15 border-amber-500/70 text-amber-200'
                  : 'bg-[#111827] border-slate-800 text-slate-300 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>Worst-Case (Robust)</span>
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">90% CI upper surge bound</div>
            </button>
          </div>
        </div>
      )}

      {/* Altitude Band Selector */}
      <div className="p-4 border-b border-slate-800">
        <div className="flex items-center justify-between mb-2.5">
          <h2 className="font-display text-xs font-semibold tracking-wider uppercase text-slate-300">
            Altitude Band Filter
          </h2>
          <span className="font-mono-tabular text-xs text-slate-400">AMSL</span>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          {ALTITUDE_BANDS.map((band) => {
            const active = band.id === altitudeBand;
            return (
              <button
                key={band.id}
                type="button"
                onClick={() => onChangeAltitudeBand(band.id)}
                className={`px-3 py-2 text-left rounded border transition-colors duration-150 ${
                  active
                    ? 'bg-cyan-500/12 border-cyan-500/70 text-cyan-200'
                    : 'bg-[#111827] border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white'
                }`}
              >
                <div className="text-xs font-semibold whitespace-nowrap truncate">{band.label}</div>
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-slate-400 leading-relaxed">
          {ALTITUDE_BANDS.find((b) => b.id === altitudeBand)?.description}
        </p>
      </div>

      {/* Density Ramp Legend & Map Overlays */}
      <div className="p-4 border-b border-slate-800 space-y-3.5">
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <span className="font-display text-xs font-semibold tracking-wider uppercase text-slate-300">
              Projected Traffic Density
            </span>
            <span className="font-mono-tabular text-xs text-slate-400">0–100 Index</span>
          </div>
          <div
            className="h-2.5 w-full rounded-sm border border-slate-800"
            style={{
              background:
                'linear-gradient(90deg, #10B981 0%, #84CC16 30%, #F59E0B 55%, #F97316 78%, #EF4444 100%)',
            }}
          />
          <div className="mt-1.5 flex items-center justify-between text-[11px] font-mono-tabular text-slate-400">
            <span className="text-emerald-400">0–27 Low</span>
            <span className="text-amber-400">28–51 Mod</span>
            <span className="text-orange-400">52–75 High</span>
            <span className="text-red-400">76+ Severe</span>
          </div>
        </div>

        <div className="pt-1 border-t border-slate-800/70">
          <div className="flex items-center gap-1.5 mb-2 text-xs font-medium text-slate-400">
            <Layers className="w-3.5 h-3.5 text-slate-400" />
            <span>Radar Layers</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={onToggleHeatmap}
              className={`px-2 py-1.5 text-xs rounded border transition-colors whitespace-nowrap ${
                showHeatmap
                  ? 'bg-slate-800 border-slate-600 text-slate-100'
                  : 'bg-[#0E131D] border-slate-800/80 text-slate-500 hover:text-slate-300'
              }`}
            >
              Heat Field
            </button>
            <button
              type="button"
              onClick={onToggleAirfields}
              className={`px-2 py-1.5 text-xs rounded border transition-colors whitespace-nowrap ${
                showAirfields
                  ? 'bg-slate-800 border-slate-600 text-slate-100'
                  : 'bg-[#0E131D] border-slate-800/80 text-slate-500 hover:text-slate-300'
              }`}
            >
              Airfields
            </button>
            <button
              type="button"
              onClick={onToggleChokepoints}
              className={`px-2 py-1.5 text-xs rounded border transition-colors whitespace-nowrap ${
                showChokepoints
                  ? 'bg-slate-800 border-slate-600 text-slate-100'
                  : 'bg-[#0E131D] border-slate-800/80 text-slate-500 hover:text-slate-300'
              }`}
            >
              TMA Rings
            </button>
            <button
              type="button"
              onClick={onToggleLowerAirspace}
              className={`px-2 py-1.5 text-xs rounded border transition-colors whitespace-nowrap ${
                showLowerAirspace
                  ? 'bg-sky-950/60 border-sky-600/70 text-sky-200'
                  : 'bg-[#0E131D] border-slate-800/80 text-slate-500 hover:text-slate-300'
              }`}
              title="Toggle UK AIP airspace boundaries at or below 5,000 ft, including military MATZs"
            >
              AIP ≤5,000 ft
            </button>
            {onToggleAirproxRisk && (
              <button
                type="button"
                onClick={onToggleAirproxRisk}
                className={`col-span-2 px-2 py-1.5 text-xs rounded border transition-colors whitespace-nowrap ${
                  showAirproxRisk
                    ? 'bg-orange-950/50 border-orange-600/70 text-orange-200'
                    : 'bg-[#0E131D] border-slate-800/80 text-slate-500 hover:text-slate-300'
                }`}
                title="Expected rate of low-level GA airproxes, from the traffic forecast and UK Airprox Board records 2014-25"
              >
                Airprox Risk
              </button>
            )}
            {onToggleLightMap && (
              <button
                type="button"
                onClick={onToggleLightMap}
                aria-pressed={!!lightMap}
                className={`col-span-2 px-2 py-1.5 text-xs rounded border transition-colors whitespace-nowrap ${
                  lightMap
                    ? 'bg-slate-200 border-slate-300 text-slate-900'
                    : 'bg-[#0E131D] border-slate-800/80 text-slate-500 hover:text-slate-300'
                }`}
                title="Switch the map between a dark radar background and a light chart-style background"
              >
                {lightMap ? 'Light Map (on)' : 'Light Map'}
              </button>
            )}
          </div>
          {showAirproxRisk && airproxRisk && <AirproxRiskCard risk={airproxRisk} hourUtc={selectedHourUtc} />}
        </div>

        {/* Cockpit Aural Traffic Alerts & Audition */}
        {onTestSoundAlert && (
          <div className="pt-2.5 border-t border-slate-800/70">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-300">
                {soundAlertsEnabled ? (
                  <Volume2 className="w-3.5 h-3.5 text-cyan-400" />
                ) : (
                  <VolumeX className="w-3.5 h-3.5 text-slate-500" />
                )}
                <span>Cockpit Audio Alerts</span>
              </div>
              {onToggleSoundAlerts && (
                <button
                  type="button"
                  onClick={onToggleSoundAlerts}
                  className={`px-2 py-0.5 text-[11px] font-mono-tabular rounded border transition-colors ${
                    soundAlertsEnabled
                      ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-300'
                      : 'bg-[#0E131D] border-slate-800 text-slate-500 hover:text-slate-300'
                  }`}
                >
                  {soundAlertsEnabled ? 'ARMED' : 'MUTED'}
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onTestSoundAlert('high')}
                className="px-2.5 py-1.5 text-[11px] font-medium rounded border border-amber-700/50 bg-amber-950/30 text-amber-200 hover:bg-amber-900/40 hover:border-amber-500/70 transition-colors whitespace-nowrap"
                title="Play High Congestion (52–75) cockpit advisory chime"
              >
                Test Caution (≥52)
              </button>
              <button
                type="button"
                onClick={() => onTestSoundAlert('severe')}
                className="px-2.5 py-1.5 text-[11px] font-medium rounded border border-red-800/60 bg-red-950/35 text-red-200 hover:bg-red-900/45 hover:border-red-500/70 transition-colors whitespace-nowrap"
                title="Play Severe Congestion (≥76) master traffic warning"
              >
                Test Warning (≥76)
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Selected Sector VFR Briefing */}
      {sector && current && bandData && (
        <div className="p-4 flex-1 flex flex-col justify-between gap-4">
          <div className="space-y-3.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs text-slate-400">
                  <span className="font-mono-tabular font-semibold text-cyan-400">{sector.icaoOrCode}</span>
                  <span aria-hidden="true">·</span>
                  <span className="truncate">{sector.category}</span>
                </div>
                <h3 className="font-display text-base font-semibold text-white truncate mt-0.5">
                  {sector.name}
                </h3>
                <div className="text-xs text-slate-400 mt-0.5">
                  {sector.region} · Elev {sector.elevationFt} ft
                </div>
              </div>
              <button
                type="button"
                onClick={onCenterSelectedSector}
                className="shrink-0 p-2 rounded border border-slate-800 bg-[#111827] text-slate-300 hover:text-cyan-300 hover:border-slate-700 transition-colors"
                title="Focus sector on map"
                aria-label="Focus sector on map"
              >
                <Crosshair className="w-4 h-4" />
              </button>
            </div>

            {/* Quick Sector Selector */}
            <select
              aria-label="Select UK sector or airfield"
              value={sector.id}
              onChange={(e) => onSelectSector(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-[#111827] border border-slate-800 rounded text-slate-200 focus:outline-none focus:border-cyan-500"
            >
              {sectors.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.icaoOrCode} — {s.name} ({s.region})
                </option>
              ))}
            </select>

            {/* Primary Congestion & Flight Category Readout */}
            {(() => {
              const nomBand = nominalSectorForecasts?.[sector.id]?.[selectedHourUtc]?.bands[altitudeBand] ?? bandData;
              const robustDelta = bandData.congestionScore - nomBand.congestionScore;
              const tierUpgraded =
                policyMode === 'robust' &&
                ((nomBand.congestionScore < 52 && bandData.congestionScore >= 52) ||
                  (nomBand.congestionScore < 76 && bandData.congestionScore >= 76));
              const confPct = current.confidencePct ?? 84;
              const confLevel = current.confidenceLevel ?? 'High';
              const confBadgeStyle =
                confLevel === 'High'
                  ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                  : confLevel === 'Moderate'
                  ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                  : 'bg-rose-500/15 border-rose-500/50 text-rose-300';

              return (
                <>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div
                      className={`p-3 bg-[#111827] border rounded ${
                        policyMode === 'robust' ? 'border-amber-500/40' : 'border-slate-800'
                      }`}
                    >
                      <div className="text-[11px] text-slate-400 uppercase tracking-wider">
                        {policyMode === 'robust' ? '95th% Congestion' : 'Congestion'}
                      </div>
                      <div className="mt-1 flex items-baseline gap-1.5 flex-wrap">
                        <span
                          className={`font-mono-tabular text-2xl font-bold ${scoreToTextClass(
                            bandData.congestionScore
                          )}`}
                        >
                          {bandData.congestionScore}
                        </span>
                        <span className="font-mono-tabular text-xs text-slate-400">
                          {policyMode === 'robust'
                            ? `/100 (Exp ${nomBand.congestionScore}, +${robustDelta})`
                            : `/100 (${bandData.congestionScoreLow}–${bandData.congestionScoreHigh})`}
                        </span>
                      </div>
                      <div className="mt-0.5 text-xs text-slate-300">{bandData.densityLabel} density</div>
                    </div>

                    <div
                      className={`p-3 bg-[#111827] border rounded ${
                        policyMode === 'robust' ? 'border-amber-500/40' : 'border-slate-800'
                      }`}
                    >
                      <div className="text-[11px] text-slate-400 uppercase tracking-wider">
                        {policyMode === 'robust' ? '95th% Traffic' : 'Est. Traffic (90% CI)'}
                      </div>
                      <div className="mt-1 flex items-baseline gap-1.5 flex-wrap">
                        <span className="font-mono-tabular text-2xl font-bold text-slate-100">
                          {bandData.projectedAircraft}
                        </span>
                        <span className="font-mono-tabular text-xs text-slate-400">
                          {policyMode === 'robust'
                            ? `ac/25nm (Exp ${nomBand.projectedAircraft})`
                            : `ac/25nm (${bandData.projectedAircraftLow}–${bandData.projectedAircraftHigh})`}
                        </span>
                      </div>
                      {catStyle && (
                        <div className={`mt-0.5 text-xs font-medium ${catStyle.textClass}`}>
                          {catStyle.symbol} {catStyle.label}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Pilot Forecast Confidence & Policy Escalation Banner */}
                  <div className="px-3 py-2 bg-[#0E131D] border border-slate-800 rounded space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-400 uppercase tracking-wider">Forecast Confidence</span>
                      <span className={`px-2 py-0.5 text-[11px] font-mono-tabular font-semibold rounded border ${confBadgeStyle}`}>
                        {confLevel.toUpperCase()} · {confPct}%
                      </span>
                    </div>
                    {current.confidenceReason && (
                      <p className="text-[11px] text-slate-400 leading-snug">{current.confidenceReason}</p>
                    )}
                    {tierUpgraded && (
                      <p className="text-[11px] text-amber-300 font-medium pt-0.5">
                        ⚠ Robust 95th% policy upgrades sector from {nomBand.densityLabel} ({nomBand.congestionScore}) →{' '}
                        {bandData.densityLabel} ({bandData.congestionScore}).
                      </p>
                    )}
                  </div>
                </>
              );
            })()}

            {/* Hourly Weather Telemetry Table */}
            <div className="border border-slate-800 rounded divide-y divide-slate-800/80 bg-[#0E131D]">
              <div className="px-3 py-2 flex items-center justify-between text-xs">
                <span className="text-slate-400">Est. Cloud Base (LCL)</span>
                <span className="font-mono-tabular text-slate-100 font-medium">
                  {current.weather.cloudBaseFt.toLocaleString()} ft
                </span>
              </div>
              <div className="px-3 py-2 flex items-center justify-between text-xs">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <Eye className="w-3.5 h-3.5 text-slate-500" />
                  Horizontal Visibility
                </span>
                <span className="font-mono-tabular text-slate-100 font-medium">
                  {current.weather.visibilityKm.toFixed(1)} km
                </span>
              </div>
              <div className="px-3 py-2 flex items-center justify-between text-xs">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <Wind className="w-3.5 h-3.5 text-slate-500" />
                  Surface Wind / Gusts
                </span>
                <span className="font-mono-tabular text-slate-100 font-medium">
                  {current.weather.windKt.toFixed(0)} / {current.weather.gustKt.toFixed(0)} kt
                </span>
              </div>
              <div className="px-3 py-2 flex items-center justify-between text-xs">
                <span className="text-slate-400">Low Cloud · Precip</span>
                <span className="font-mono-tabular text-slate-100 font-medium">
                  {current.weather.lowCloudPct}% · {current.weather.precipMm.toFixed(1)} mm/h
                </span>
              </div>
            </div>

            {/* Calendar, Airshows & NOTAMs Section */}
            <div className="p-3 bg-[#0E131D] border border-slate-800 rounded space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                  <Radio className="w-3.5 h-3.5 text-amber-400" />
                  <span>Events, Holidays & NOTAMs</span>
                </span>
                {onAddCustomEvent && (
                  <button
                    type="button"
                    onClick={() => setShowAddNotamForm((v) => !v)}
                    className="text-[11px] text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-0.5 font-medium"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{showAddNotamForm ? 'Close' : 'Add NOTAM'}</span>
                  </button>
                )}
              </div>

              {/* Calendar Holiday Badges */}
              {(calendarStatus?.isBankHoliday || calendarStatus?.isSchoolHoliday) && (
                <div className="flex flex-wrap gap-1.5">
                  {calendarStatus.isBankHoliday && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-cyan-500/15 border border-cyan-500/40 text-cyan-200">
                      <Calendar className="w-3 h-3" />
                      <span>{calendarStatus.bankHolidayName ?? 'UK Bank Holiday'}</span>
                    </span>
                  )}
                  {calendarStatus.isSchoolHoliday && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-slate-800 border border-slate-700 text-slate-300">
                      <Calendar className="w-3 h-3" />
                      <span>{calendarStatus.schoolHolidayName ?? 'School Holiday'}</span>
                    </span>
                  )}
                </div>
              )}

              {/* Quick Custom NOTAM / Fly-In Simulator Form */}
              {showAddNotamForm && (
                <form
                  onSubmit={(e) => void handleSubmitCustomEvent(e)}
                  className="p-2.5 bg-[#111827] border border-slate-700/80 rounded space-y-2 text-xs"
                >
                  <div className="text-[11px] text-slate-300 font-medium">
                    Simulate Event / NOTAM at <span className="text-cyan-300 font-mono-tabular">{sector.icaoOrCode}</span> (08–17Z)
                  </div>
                  <input
                    type="text"
                    required
                    value={newEventTitle}
                    onChange={(e) => setNewEventTitle(e.target.value)}
                    placeholder="e.g. Booker Summer Fly-In or Temporary RA(T)"
                    className="w-full px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700 rounded text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      aria-label="Event or NOTAM type"
                      value={newEventType}
                      onChange={(e) => setNewEventType(e.target.value as AirspaceEventType)}
                      className="px-2 py-1.5 text-xs bg-[#0B0F17] border border-slate-700 rounded text-slate-200"
                    >
                      <option value="RA(T) NOTAM">RA(T) NOTAM</option>
                      <option value="Fly-In">Fly-In</option>
                      <option value="Airshow">Airshow</option>
                      <option value="Military Exercise">Military Exercise</option>
                    </select>
                    <div className="flex items-center gap-1.5 px-2 py-1 bg-[#0B0F17] border border-slate-700 rounded">
                      <span className="text-[11px] text-slate-400">Surge:</span>
                      <input
                        type="number"
                        min={5}
                        max={35}
                        value={newEventDelta}
                        onChange={(e) => setNewEventDelta(Number(e.target.value))}
                        className="w-full text-right font-mono-tabular bg-transparent text-amber-300 focus:outline-none"
                      />
                      <span className="text-[11px] text-slate-500">pts</span>
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={isUpdatingEvents || !newEventTitle.trim()}
                    className="w-full py-1.5 rounded bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition-colors"
                  >
                    {isUpdatingEvents ? 'Applying...' : `Apply to ${sector.icaoOrCode}`}
                  </button>
                </form>
              )}

              {/* Active Events on Selected Sector at Current Hour */}
              {current.activeEvents && current.activeEvents.length > 0 ? (
                <div className="space-y-1.5">
                  {current.activeEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="p-2 rounded bg-amber-950/35 border border-amber-700/50 text-xs space-y-1"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="font-medium text-amber-200 leading-snug">
                          <span className="font-mono-tabular text-[10px] uppercase px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 mr-1.5">
                            {ev.type}
                          </span>
                          {ev.title}
                        </div>
                        {ev.isCustom && onDeleteCustomEvent && (
                          <button
                            type="button"
                            onClick={() => void onDeleteCustomEvent(ev.id)}
                            className="text-slate-400 hover:text-red-300 shrink-0 p-0.5"
                            title="Remove custom event"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="text-[11px] font-mono-tabular text-amber-300/90">
                        {ev.notamRef} · {String(ev.startHourUtc).padStart(2, '0')}:00–
                        {String(ev.endHourUtc).padStart(2, '0')}:00Z (+{ev.congestionDeltaPts} pts)
                      </div>
                      <p className="text-[11px] text-slate-300 leading-relaxed">{ev.summary}</p>
                    </div>
                  ))}
                </div>
              ) : activeTargetDateEvents.length > 0 ? (
                <div className="space-y-1.5">
                  <div className="text-[11px] text-slate-400">
                    No active NOTAM at {sector.icaoOrCode} ({String(selectedHourUtc).padStart(2, '0')}Z). Active across UK tomorrow:
                  </div>
                  {activeTargetDateEvents.slice(0, 3).map((ev) => (
                    <div
                      key={ev.id}
                      className="flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-[#111827] border border-slate-800 text-[11px]"
                    >
                      <button
                        type="button"
                        onClick={() => ev.sectorId && onSelectSector(ev.sectorId)}
                        className="text-left truncate hover:text-cyan-300 text-slate-200 flex-1"
                        title={ev.summary}
                      >
                        <span className="font-mono-tabular text-amber-400 font-semibold mr-1.5">
                          {ev.icaoOrCode ?? ev.region}
                        </span>
                        <span>{ev.title}</span>
                      </button>
                      {ev.isCustom && onDeleteCustomEvent ? (
                        <button
                          type="button"
                          onClick={() => void onDeleteCustomEvent(ev.id)}
                          className="text-slate-500 hover:text-red-300 shrink-0"
                          title="Remove custom event"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      ) : (
                        <span className="font-mono-tabular text-slate-400 shrink-0">
                          {String(ev.startHourUtc).padStart(2, '0')}–{String(ev.endHourUtc).padStart(2, '0')}Z
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              ) : upcomingUkEvents.length > 0 ? (
                <div className="space-y-1">
                  <div className="text-[11px] text-slate-400">Next scheduled UK Airshows & NOTAMs:</div>
                  {upcomingUkEvents.slice(0, 2).map((ev) => (
                    <div key={ev.id} className="text-[11px] text-slate-300 flex items-center justify-between gap-2">
                      <span className="truncate">
                        <span className="font-mono-tabular text-cyan-400 mr-1">{ev.icaoOrCode}</span>
                        {ev.title}
                      </span>
                      <span className="font-mono-tabular text-slate-500 shrink-0">{ev.startDateIso}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>

            {/* 5-Year Historical Weather-vs-ADS-B Analogs */}
            <div className="p-3 bg-[#0E131D] border border-slate-800 rounded space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5 text-cyan-400" />
                  <span>5-Year Historical Analogs</span>
                </span>
                {analogs && analogs.matchCount > 0 && (
                  <span className="font-mono-tabular text-[11px] text-slate-400">
                    {analogs.minCongestion}–{analogs.maxCongestion}/100 range
                  </span>
                )}
              </div>

              {analogsLoading && !analogs ? (
                <div className="h-10 bg-slate-800/40 rounded animate-pulse" />
              ) : analogs ? (
                <>
                  <p className="text-xs text-slate-200 leading-relaxed">{analogs.summaryText}</p>
                  {analogs.topAnalogs.length > 0 && (
                    <div className="pt-1.5 border-t border-slate-800/70 space-y-1">
                      {analogs.topAnalogs.map((ex) => (
                        <div
                          key={ex.dateIso}
                          className="flex items-center justify-between text-[11px] font-mono-tabular text-slate-400"
                        >
                          <span>{ex.dateIso}</span>
                          <span>
                            {ex.cloudBaseFt.toLocaleString()} ft · {ex.gustKt} kt
                          </span>
                          <span className={`font-semibold ${scoreToTextClass(ex.congestionScore)}`}>
                            {ex.congestionScore}/100
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <p className="text-xs text-slate-500">Historical analogs unavailable.</p>
              )}
            </div>

            {/* Sector 24h Mini Bar Profile */}
            <div>
              <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1.5">
                <span>24h Sector Profile</span>
                <span className="font-mono-tabular">00–23 UTC</span>
              </div>
              <div className="h-12 flex items-end gap-[2px] bg-[#0E131D] border border-slate-800 rounded px-1.5 pt-2 pb-1">
                {hourlySeries.map((item) => {
                  const s = item.bands[altitudeBand].congestionScore;
                  const active = item.hourUtc === selectedHourUtc;
                  return (
                    <div
                      key={item.hourUtc}
                      className="flex-1 h-full flex items-end"
                      title={`${String(item.hourUtc).padStart(2, '0')}:00 UTC · ${s}/100`}
                    >
                      <div
                        className={`w-full rounded-t-[1px] transition-opacity ${
                          active ? 'opacity-100 ring-1 ring-white' : 'opacity-70'
                        }`}
                        style={{
                          height: `${Math.max(8, s)}%`,
                          backgroundColor: scoreToHex(s),
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Forecast Drivers */}
            <div>
              <div className="text-[11px] text-slate-400 uppercase tracking-wider mb-1.5">
                Primary Congestion Drivers
              </div>
              <ul className="space-y-1 text-xs text-slate-300 leading-snug">
                {current.topDrivers.map((driver) => (
                  <li key={driver} className="flex items-start gap-2">
                    <span className="text-cyan-400 mt-0.5" aria-hidden="true">
                      –
                    </span>
                    <span>{driver}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2.5 text-[11px] text-slate-400 leading-relaxed border-t border-slate-800/70 pt-2">
                {sector.runwayOrAirspaceNote}
              </p>
            </div>

            {/* AI Pre-Flight Briefing & Token Usage */}
            <div className="bg-[#0E131D] border border-slate-800 rounded-md p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] text-cyan-300 uppercase tracking-wider font-medium">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>AI Briefing & Cost</span>
                </div>
                <button
                  type="button"
                  onClick={handleGenerateBriefing}
                  disabled={aiBriefingLoading}
                  className="px-2 py-0.5 text-[11px] rounded bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-500/40 disabled:opacity-50"
                >
                  {aiBriefingLoading ? 'Generating...' : 'Generate'}
                </button>
              </div>
              {aiBriefing ? (
                <div className="space-y-1.5 text-xs text-slate-300">
                  <p className="leading-snug">{aiBriefing.summary}</p>
                  <ul className="space-y-0.5 text-[11px] text-slate-400">
                    {aiBriefing.recommendations.map((rec) => (
                      <li key={rec}>• {rec}</li>
                    ))}
                  </ul>
                  <div className="pt-1 border-t border-slate-800 flex items-center justify-between text-[10px] font-mono text-slate-400">
                    <span>
                      {aiBriefing.source === 'gemini-ai' ? aiBriefing.model : 'local fallback'}
                    </span>
                    <span>
                      {aiBriefing.callTokens} tok · ${aiBriefing.callCostUsd.toFixed(5)}
                      {sessionUsage ? ` (sess: ${sessionUsage.totalTokens} tok)` : ''}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-slate-500">
                  Generate an AI sortie summary and track Gemini token cost per run.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}

const RISK_LEVELS: AirproxRiskLevel[] = ['Moderate', 'High', 'Severe'];

function fmtRate(v: number): string {
  return v >= 0.995 ? v.toFixed(1) : v >= 0.0995 ? v.toFixed(2) : v.toFixed(3);
}

function AirproxRiskCard({ risk, hourUtc }: { risk: AirproxRiskSummary; hourUtc: number }) {
  const vsTypical = risk.typicalDay > 0 ? risk.expectedDay / risk.typicalDay : 1;
  const vsLabel = vsTypical >= 1.15 ? 'above' : vsTypical <= 0.87 ? 'below' : 'close to';
  return (
    <div className="mt-2 rounded border border-orange-900/50 bg-orange-950/15 p-2.5 space-y-2 text-xs">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-slate-300">Expected low-level GA airproxes</span>
        <span className="font-mono-tabular text-orange-200">{fmtRate(risk.expectedDay)} / day</span>
      </div>
      <div className="text-slate-400 leading-snug">
        {vsLabel === 'close to' ? 'Close to' : `${Math.round(Math.abs(vsTypical - 1) * 100)}% ${vsLabel}`} a typical day this month (
        {fmtRate(risk.typicalDay)}). At {String(hourUtc).padStart(2, '0')}Z: {fmtRate(risk.expectedThisHour)} per hour UK-wide.
      </div>
      {risk.topCells.length > 0 && (
        <div>
          <div className="text-slate-400 mb-1">Highest risk at this hour</div>
          <ul className="space-y-0.5">
            {risk.topCells.map((c) => (
              <li key={`${c.lat},${c.lon}`} className="flex items-center justify-between gap-2">
                <span className="truncate text-slate-200">
                  near {c.sectorName}{' '}
                  <span className="font-mono-tabular text-slate-500">
                    {c.lat.toFixed(1)}N {Math.abs(c.lon).toFixed(1)}
                    {c.lon < 0 ? 'W' : 'E'}
                  </span>
                </span>
                <span className="font-mono-tabular" style={{ color: riskLevelColor(c.level) }}>
                  {c.relative.toFixed(1)}× avg
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex items-center gap-2 flex-wrap text-[11px] text-slate-400">
        {RISK_LEVELS.map((lv) => (
          <span key={lv} className="flex items-center gap-1">
            <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: riskLevelColor(lv, 0.6) }} />
            {lv === 'Moderate' ? '0.5–2×' : lv === 'High' ? '2–5×' : '≥5×'}
          </span>
        ))}
        <span>average cell-hour</span>
      </div>
      <p className="text-[11px] text-slate-500 leading-snug">
        Traffic forecast × local airprox history ({risk.meta.airproxesUsed.toLocaleString()} UK Airprox Board reports,
        2014–25). Glider airproxes are left out until FLARM traffic is in the model. A relative guide, not a prediction of
        individual events.
      </p>
    </div>
  );
}
