import { type ChangeEvent, useRef, useState } from 'react';
import { Database, Download, RefreshCw, RotateCcw, Upload } from 'lucide-react';
import type { ModelArchitecture, ModelMetrics, TrainingConfig } from '../shared/ukAirspace';

interface ModelTrainingViewProps {
  metrics: ModelMetrics;
  isTraining: boolean;
  onRetrain: (config: TrainingConfig) => void;
  onUploadAdsbDataset: (filename: string, content: string, config: TrainingConfig) => Promise<void>;
  onClearAdsbDataset: (config: TrainingConfig) => void;
}

export function ModelTrainingView({
  metrics,
  isTraining,
  onRetrain,
  onUploadAdsbDataset,
  onClearAdsbDataset,
}: ModelTrainingViewProps) {
  const [modelType, setModelType] = useState<ModelArchitecture>(metrics.activeModelType ?? 'ensemble');
  const [trainingYears, setTrainingYears] = useState(metrics.trainingYears);
  const [ridgeAlpha, setRidgeAlpha] = useState(metrics.ridgeAlpha);
  const [peakSurgeWeight, setPeakSurgeWeight] = useState(metrics.peakSurgeWeight ?? 1.5);
  const [includeWeekendInteraction, setIncludeWeekendInteraction] = useState(metrics.includeWeekendInteraction);
  const [hoveredMonthIdx, setHoveredMonthIdx] = useState<number | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const currentConfig: TrainingConfig = {
    modelType,
    trainingYears,
    ridgeAlpha,
    peakSurgeWeight,
    includeWeekendInteraction,
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadNotice(null);
    try {
      const content = await file.text();
      await onUploadAdsbDataset(file.name, content, currentConfig);
      setUploadNotice(`Ingested ${file.name} and recalibrated model + 90% uncertainty intervals.`);
    } catch {
      // Error surfaced via top-level banner
    }
  };

  const handleLoadSampleDataset = async () => {
    setUploadNotice(null);
    try {
      const res = await fetch('/api/adsb/sample.csv');
      if (!res.ok) {
        throw new Error('Unable to fetch bundled empirical UK ADS-B CSV');
      }
      const csvText = await res.text();
      await onUploadAdsbDataset('uk_adsb_empirical_2023_2026.csv', csvText, currentConfig);
      setUploadNotice('Loaded real 2023–2026 UK sub-5,000 ft ADS-B dataset (adsb.lol ODbL) and retrained model.');
    } catch {
      // Error surfaced via top-level banner
    }
  };

  // Seasonal Validation Dual-Line SVG Geometry
  const chartW = 720;
  const chartH = 210;
  const padL = 36;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const innerW = chartW - padL - padR;
  const innerH = chartH - padT - padB;

  const curvePts = metrics.validationCurve.map((pt, i) => {
    const x = padL + (i / Math.max(1, metrics.validationCurve.length - 1)) * innerW;
    const yAct = padT + innerH - (pt.actualMeanCongestion / 100) * innerH;
    const yPred = padT + innerH - (pt.predictedMeanCongestion / 100) * innerH;
    return { x, yAct, yPred, pt };
  });

  const actualLine = curvePts.map((p) => `${p.x.toFixed(1)},${p.yAct.toFixed(1)}`).join(' ');
  const predLine = curvePts.map((p) => `${p.x.toFixed(1)},${p.yPred.toFixed(1)}`).join(' ');

  // Scatter SVG Geometry (Cloud Base ft vs Congestion)
  const scatW = 460;
  const scatH = 210;
  const sPadL = 36;
  const sPadR = 14;
  const sPadT = 16;
  const sPadB = 28;
  const sInnerW = scatW - sPadL - sPadR;
  const sInnerH = scatH - sPadT - sPadB;

  const hoveredCurve = hoveredMonthIdx !== null ? metrics.validationCurve[hoveredMonthIdx] : null;

  return (
    <div className="flex-1 overflow-y-auto bg-[#07090E] p-4 md:p-6">
      <div className="max-w-[1280px] mx-auto space-y-6">
        {/* Top Summary Header */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-4 border-b border-slate-800">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
                Pre-2026 Training & 2026 Holdout Validation Model
              </h1>
              <span
                className={`px-2.5 py-0.5 text-[11px] font-mono-tabular font-medium rounded border ${
                  metrics.adsbSource === 'calibrated-simulated'
                    ? 'bg-slate-800/80 border-slate-700 text-slate-300'
                    : 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                }`}
              >
                {metrics.adsbSource === 'calibrated-simulated'
                  ? 'Target: Simulated CAA/ADS-B Fallback'
                  : metrics.adsbSource === 'empirical-full'
                  ? 'Target: Empirical UK ADS-B (100%)'
                  : 'Target: Empirical UK ADS-B + Fallback'}
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-400">
              Train: {metrics.dateRangeStart} to {metrics.dateRangeEnd} · 2026 Holdout: {metrics.validationDateStart} to{' '}
              {metrics.validationDateEnd} ·{' '}
              {metrics.weatherSource === 'open-meteo-live'
                ? 'Live Open-Meteo UK Reanalysis Archive'
                : 'Calibrated UK Meteorological Baseline'}
            </p>
          </div>
          <div className="text-xs font-mono-tabular text-slate-400">
            {metrics.pretrained ? 'Pre-trained model, built' : 'Last trained'} {new Date(metrics.trainedAtIso).toUTCString()}
          </div>
        </div>

        {/* 5-Column Quantitative Validation & Uncertainty Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded">
            <div className="text-xs text-slate-400 uppercase tracking-wider">2026 Holdout R² Fit</div>
            <div className="mt-1.5 font-mono-tabular text-2xl font-bold text-cyan-400">
              {(metrics.r2 * 100).toFixed(1)}%
            </div>
            <div className="mt-1 text-xs text-slate-400">
              Out-of-time 2026 ({metrics.validationSamples.toLocaleString()} obs)
            </div>
          </div>

          <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded">
            <div className="text-xs text-slate-400 uppercase tracking-wider">Daytime Error (08–18 UTC)</div>
            <div className="mt-1.5 font-mono-tabular text-2xl font-bold text-slate-100">
              {metrics.daytimeMae.toFixed(2)}{' '}
              <span className="text-xs font-normal text-slate-400">MAE / {metrics.daytimeRmse.toFixed(2)} RMSE</span>
            </div>
            <div className="mt-1 text-xs text-slate-400">
              All-hours: {metrics.mae.toFixed(2)} MAE · {metrics.rmse.toFixed(2)} RMSE
            </div>
          </div>

          <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded">
            <div className="text-xs text-slate-400 uppercase tracking-wider">Hotspot Surge Detection (≥52)</div>
            <div className="mt-1.5 font-mono-tabular text-2xl font-bold text-amber-400">
              {metrics.hotspotRecallPct.toFixed(1)}%{' '}
              <span className="text-xs font-normal text-slate-400">Recall</span>
            </div>
            <div className="mt-1 text-xs text-slate-400">
              Precision {metrics.hotspotPrecisionPct.toFixed(1)}% · Severe (≥76) {metrics.severeRecallPct.toFixed(1)}%
            </div>
          </div>

          <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded">
            <div className="text-xs text-slate-400 uppercase tracking-wider">Weather Skill & Rank Fit</div>
            <div className="mt-1.5 font-mono-tabular text-2xl font-bold text-emerald-400">
              +{(metrics.climatologySkillScore * 100).toFixed(1)}%
            </div>
            <div className="mt-1 text-xs text-slate-400">
              vs. climatology · Spearman ρ = {metrics.rankSpearman.toFixed(3)}
            </div>
          </div>

          <div className="p-4 bg-[#0B0F17] border border-slate-800 rounded col-span-2 lg:col-span-1">
            <div className="text-xs text-slate-400 uppercase tracking-wider">90% Residual Quantiles</div>
            <div className="mt-1.5 font-mono-tabular text-xl font-bold text-amber-300">
              {metrics.uncertainty.residualQ05.toFixed(1)} / +{metrics.uncertainty.residualQ95.toFixed(1)}{' '}
              <span className="text-xs font-normal text-slate-400">pts</span>
            </div>
            <div className="mt-1 text-xs text-slate-400">
              {metrics.uncertainty.holdoutYearLabel} ({metrics.uncertainty.holdoutCoveragePct}% cov.)
            </div>
          </div>
        </div>

        {/* Historical UK ADS-B / OpenSky / CAA Ingestion Panel */}
        <div className="bg-[#0B0F17] border border-slate-800 rounded p-5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-cyan-400 shrink-0" />
                <h2 className="font-display text-base font-semibold text-white">
                  Historical UK ADS-B / OpenSky / CAA Movement Ingestion
                </h2>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed max-w-3xl">
                Upload aggregated UK ADS-B, OpenSky, or CAA airfield movement <code className="text-slate-200">.csv</code> or{' '}
                <code className="text-slate-200">.json</code> files (<code className="text-slate-300">date</code>, optional{' '}
                <code className="text-slate-300">hour_utc</code>, <code className="text-slate-300">icao</code> or{' '}
                <code className="text-slate-300">region</code>, plus <code className="text-slate-300">aircraft_25nm</code>,{' '}
                <code className="text-slate-300">caa_movements</code>, or <code className="text-slate-300">congestion_index</code>).
                Unmatched archive hours automatically fall back to the calibrated UK VFR baseline.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.json,text/csv,application/json"
                onChange={(e) => void handleFileChange(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={isTraining}
                onClick={() => fileInputRef.current?.click()}
                className="px-3.5 py-2 text-xs font-semibold rounded bg-cyan-500 hover:bg-cyan-400 disabled:opacity-60 text-slate-950 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Upload CSV / JSON</span>
              </button>

              <button
                type="button"
                disabled={isTraining}
                onClick={() => void handleLoadSampleDataset()}
                className="px-3 py-2 text-xs font-medium rounded border border-slate-700 bg-[#0E131D] hover:border-cyan-500 text-slate-200 hover:text-cyan-200 disabled:opacity-60 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Database className="w-3.5 h-3.5 text-cyan-400" />
                <span>Load Real 2023–2026 UK ADS-B</span>
              </button>

              <a
                href="/api/adsb/sample.csv"
                download="uk_adsb_empirical_2023_2026.csv"
                className="px-3 py-2 text-xs font-medium rounded border border-slate-800 bg-[#0E131D] hover:border-slate-600 text-slate-300 hover:text-white inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Real CSV</span>
              </a>

              {metrics.adsbDataset && (
                <button
                  type="button"
                  disabled={isTraining}
                  onClick={() => {
                    setUploadNotice(null);
                    onClearAdsbDataset(currentConfig);
                  }}
                  className="px-3 py-2 text-xs font-medium rounded border border-red-900/70 bg-red-950/40 hover:bg-red-900/50 text-red-200 disabled:opacity-60 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Compare Simulated Fallback</span>
                </button>
              )}
            </div>
          </div>

          {uploadNotice && (
            <div className="mt-3 px-3 py-2 rounded bg-emerald-950/50 border border-emerald-800/70 text-emerald-200 text-xs">
              {uploadNotice}
            </div>
          )}

          {metrics.adsbDataset && (
            <div className="mt-3 pt-3 border-t border-slate-800/80 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono-tabular">
              <div>
                <span className="text-slate-400 block text-[11px]">Active Dataset</span>
                <span className="text-slate-100 font-semibold truncate block">{metrics.adsbDataset.datasetName}</span>
              </div>
              <div>
                <span className="text-slate-400 block text-[11px]">Imported Rows / Buckets</span>
                <span className="text-slate-100 font-semibold">
                  {metrics.adsbDataset.importedRows.toLocaleString()} rows ({metrics.adsbDataset.uniqueRegionHours.toLocaleString()} hrs)
                </span>
              </div>
              <div>
                <span className="text-slate-400 block text-[11px]">Empirical Span</span>
                <span className="text-slate-100 font-semibold">
                  {metrics.adsbDataset.dateRangeStart} → {metrics.adsbDataset.dateRangeEnd}
                </span>
              </div>
              <div>
                <span className="text-slate-400 block text-[11px]">Holdout Match Coverage</span>
                <span className="text-emerald-400 font-semibold">
                  {metrics.adsbDataset.matchedValidationSamples.toLocaleString()} obs ({metrics.adsbDataset.validationCoveragePct}%)
                </span>
              </div>
            </div>
          )}
        </div>

        {/* 2026 Holdout Architecture Benchmark Table */}
        {metrics.modelComparison && metrics.modelComparison.length > 0 && (
          <div className="bg-[#0B0F17] border border-slate-800 rounded p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h2 className="font-display text-sm font-semibold text-white">
                  2026 Out-of-Time Holdout Architecture Benchmark ({metrics.validationSamples.toLocaleString()} Real UK ADS-B Obs)
                </h2>
                <p className="text-xs text-slate-400">
                  Side-by-side comparison of non-linear Gradient Boosted Trees, Peak-Weighted Ridge, and Hybrid Ensemble trained strictly on pre-2026 data
                </p>
              </div>
              <span className="px-2.5 py-0.5 text-[11px] font-mono-tabular rounded bg-cyan-500/15 border border-cyan-500/50 text-cyan-300">
                Active: {(metrics.activeModelType ?? 'ensemble').toUpperCase()}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs font-mono-tabular text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-2 pr-3 font-sans font-medium">Architecture</th>
                    <th className="py-2 px-2 text-right">Holdout R²</th>
                    <th className="py-2 px-2 text-right">Daytime RMSE</th>
                    <th className="py-2 px-2 text-right">Hotspot Recall (≥52)</th>
                    <th className="py-2 px-2 text-right">Precision</th>
                    <th className="py-2 px-2 text-right">Severe Recall (≥76)</th>
                    <th className="py-2 px-2 text-right">Clim Skill</th>
                    <th className="py-2 pl-2 text-right">Spearman ρ</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.modelComparison.map((row) => {
                    const isActive = (metrics.activeModelType ?? 'ensemble') === row.modelType;
                    return (
                      <tr
                        key={row.modelType}
                        onClick={() => {
                          setModelType(row.modelType);
                          onRetrain({ ...currentConfig, modelType: row.modelType });
                        }}
                        className={`border-b border-slate-800/60 cursor-pointer transition-colors ${
                          isActive ? 'bg-cyan-500/10 text-white' : 'text-slate-300 hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="py-2 pr-3 font-sans font-medium flex items-center gap-2">
                          <span
                            className={`w-2 h-2 rounded-full ${isActive ? 'bg-cyan-400' : 'bg-slate-600'}`}
                          />
                          <span>{row.label}</span>
                        </td>
                        <td className="py-2 px-2 text-right text-cyan-300 font-semibold">
                          {(row.r2 * 100).toFixed(1)}%
                        </td>
                        <td className="py-2 px-2 text-right">{row.daytimeRmse.toFixed(2)}</td>
                        <td className="py-2 px-2 text-right text-amber-300 font-semibold">
                          {row.hotspotRecallPct.toFixed(1)}%
                        </td>
                        <td className="py-2 px-2 text-right">{row.hotspotPrecisionPct.toFixed(1)}%</td>
                        <td className="py-2 px-2 text-right">{row.severeRecallPct.toFixed(1)}%</td>
                        <td className="py-2 px-2 text-right text-emerald-400">
                          +{(row.climatologySkillScore * 100).toFixed(1)}%
                        </td>
                        <td className="py-2 pl-2 text-right">{row.rankSpearman.toFixed(3)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Main 2-Column Interactive Training + Validation Curves */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          {/* Left: Retraining Controls */}
          <div className="lg:col-span-4 bg-[#0B0F17] border border-slate-800 rounded p-5 flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div>
                <h2 className="font-display text-base font-semibold text-white">Model Calibration Controls</h2>
                <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                  Select architecture, lookback depth, regularization, and surge weighting against the UK archive.
                </p>
              </div>

              <div>
                <div className="text-xs text-slate-300 mb-1.5">Active Forecast Architecture</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      ['ensemble', 'Ensemble'],
                      ['gbdt', 'GBDT Trees'],
                      ['ridge', 'Ridge'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setModelType(id)}
                      className={`py-1.5 px-2 text-xs font-medium rounded border transition-colors ${
                        modelType === id
                          ? 'bg-cyan-500/20 border-cyan-500 text-cyan-200'
                          : 'bg-[#0E131D] border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="text-slate-300">Pre-2026 Training Window</span>
                  <span className="font-mono-tabular text-cyan-400 font-semibold">
                    {trainingYears === 4 ? 'All Pre-2026 (4+ yr)' : `${trainingYears} Prior Yr`}
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={4}
                  step={1}
                  value={trainingYears}
                  onChange={(e) => setTrainingYears(Number(e.target.value))}
                  className="radar-scrubber w-full"
                />
                <div className="flex justify-between text-[11px] font-mono-tabular text-slate-500 mt-1">
                  <span>2025 (1 yr)</span>
                  <span>2024–25</span>
                  <span>All Pre-2026</span>
                </div>
                <div className="mt-1.5 text-[11px] text-slate-400 font-mono-tabular">
                  {metrics.trainingSamples.toLocaleString()} training obs · λ = {metrics.ridgeAlpha.toFixed(1)}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="text-slate-300">Ridge Regularization (λ)</span>
                  <span className="font-mono-tabular text-cyan-400 font-semibold">{ridgeAlpha.toFixed(1)}</span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={20}
                  step={0.5}
                  value={ridgeAlpha}
                  onChange={(e) => setRidgeAlpha(Number(e.target.value))}
                  className="radar-scrubber w-full"
                />
                <div className="flex justify-between text-[11px] font-mono-tabular text-slate-500 mt-1">
                  <span>0.5 (Loose)</span>
                  <span>10.0</span>
                  <span>20.0 (Strict)</span>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="text-slate-300">Peak Surge Weight (Hotspot Recall)</span>
                  <span className="font-mono-tabular text-amber-400 font-semibold">{peakSurgeWeight.toFixed(1)}×</span>
                </div>
                <input
                  type="range"
                  min={1.0}
                  max={3.5}
                  step={0.2}
                  value={peakSurgeWeight}
                  onChange={(e) => setPeakSurgeWeight(Number(e.target.value))}
                  className="radar-scrubber w-full"
                />
                <div className="flex justify-between text-[11px] font-mono-tabular text-slate-500 mt-1">
                  <span>1.0× (Flat)</span>
                  <span>1.5× (Balanced)</span>
                  <span>3.5× (Max Surge)</span>
                </div>
              </div>

              <label className="flex items-start gap-2.5 p-3 bg-[#0E131D] border border-slate-800 rounded cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeWeekendInteraction}
                  onChange={(e) => setIncludeWeekendInteraction(e.target.checked)}
                  className="mt-0.5 accent-cyan-500"
                />
                <div className="text-xs">
                  <div className="text-slate-200 font-medium">Fair-Weather Weekend Interaction</div>
                  <div className="text-slate-400 mt-0.5">
                    Models non-linear VFR surge when high cloud bases coincide with Saturday/Sunday fly-ins.
                  </div>
                </div>
              </label>
            </div>

            <button
              type="button"
              disabled={isTraining}
              onClick={() =>
                onRetrain({
                  modelType,
                  trainingYears,
                  ridgeAlpha,
                  peakSurgeWeight,
                  includeWeekendInteraction,
                })
              }
              className="w-full py-2.5 px-4 rounded bg-cyan-500 hover:bg-cyan-400 disabled:opacity-60 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-4 h-4 ${isTraining ? 'animate-spin' : ''}`} />
              <span>{isTraining ? 'Training on Archive...' : 'Train & Update Forecast'}</span>
            </button>
          </div>

          {/* Right: 12-Month Empirical vs Model Predicted Curve */}
          <div className="lg:col-span-8 bg-[#0B0F17] border border-slate-800 rounded p-5 flex flex-col justify-between">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
              <div>
                <h2 className="font-display text-base font-semibold text-white">
                  Seasonal Holdout Validation (Actual ADS-B vs. Model)
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Monthly mean congestion density across out-of-sample UK validation periods
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs">
                <span className="inline-flex items-center gap-1.5 text-slate-300">
                  <span className="w-4 h-0.5 bg-cyan-400 inline-block" />
                  Actual ADS-B
                </span>
                <span className="inline-flex items-center gap-1.5 text-slate-300">
                  <span className="w-4 h-0.5 border-t-2 border-dashed border-amber-400 inline-block" />
                  Predicted
                </span>
              </div>
            </div>

            <div className="relative">
              <svg viewBox={`0 0 ${chartW} ${chartH}`} className="w-full h-[210px]">
                {[0, 25, 50, 75].map((tick) => {
                  const y = padT + innerH - (tick / 100) * innerH;
                  return (
                    <g key={tick}>
                      <line x1={padL} y1={y} x2={chartW - padR} y2={y} stroke="#1E293B" strokeWidth="1" />
                      <text x={padL - 8} y={y + 4} textAnchor="end" fill="#64748B" fontSize="10" fontFamily="JetBrains Mono">
                        {tick}
                      </text>
                    </g>
                  );
                })}

                {actualLine && (
                  <polyline points={actualLine} fill="none" stroke="#06B6D4" strokeWidth="2.2" strokeLinejoin="round" />
                )}
                {predLine && (
                  <polyline
                    points={predLine}
                    fill="none"
                    stroke="#F59E0B"
                    strokeWidth="2"
                    strokeDasharray="5 4"
                    strokeLinejoin="round"
                  />
                )}

                {curvePts.map((p, idx) => (
                  <g
                    key={p.pt.monthLabel}
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredMonthIdx(idx)}
                    onMouseLeave={() => setHoveredMonthIdx(null)}
                  >
                    <line
                      x1={p.x}
                      y1={padT}
                      x2={p.x}
                      y2={chartH - padB}
                      stroke={hoveredMonthIdx === idx ? '#334155' : 'transparent'}
                      strokeWidth="1"
                    />
                    <circle cx={p.x} cy={p.yAct} r={hoveredMonthIdx === idx ? 4.5 : 3} fill="#06B6D4" />
                    <circle cx={p.x} cy={p.yPred} r={hoveredMonthIdx === idx ? 4 : 2.5} fill="#F59E0B" />
                    <text
                      x={p.x}
                      y={chartH - 8}
                      textAnchor="middle"
                      fill={hoveredMonthIdx === idx ? '#F8FAFC' : '#64748B'}
                      fontSize="10"
                      fontFamily="JetBrains Mono"
                    >
                      {p.pt.monthLabel}
                    </text>
                  </g>
                ))}
              </svg>

              {hoveredCurve && (
                <div className="mt-2 px-3 py-1.5 bg-[#0E131D] border border-slate-800 rounded flex flex-wrap items-center gap-4 text-xs font-mono-tabular text-slate-300">
                  <span className="text-white font-semibold">{hoveredCurve.monthLabel}</span>
                  <span>Actual: {hoveredCurve.actualMeanCongestion}/100</span>
                  <span className="text-amber-300">Predicted: {hoveredCurve.predictedMeanCongestion}/100</span>
                  <span className="text-slate-400">Mean Cloud Base: {hoveredCurve.avgCloudBaseFt.toLocaleString()} ft</span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Bottom 2-Column: Feature Importance Weights + Weather-vs-ADS-B Scatter */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          {/* Learned Feature Weights */}
          <div className="lg:col-span-7 bg-[#0B0F17] border border-slate-800 rounded p-5">
            <h2 className="font-display text-base font-semibold text-white">
              Learned Ridge Feature Weights & Meteorological Drivers
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 mb-4">
              Relative contribution of historical weather and calendar predictors to sub-5,000 ft density
            </p>

            <div className="space-y-3">
              {metrics.featureWeights.map((fw) => (
                <div key={fw.feature} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-200">{fw.label}</span>
                    <div className="font-mono-tabular flex items-center gap-3">
                      <span className="text-slate-400">β = {fw.coefficient >= 0 ? `+${fw.coefficient.toFixed(2)}` : fw.coefficient.toFixed(2)}</span>
                      <span className="text-cyan-400 font-semibold w-12 text-right">{fw.importancePct.toFixed(1)}%</span>
                    </div>
                  </div>
                  <div className="h-2 bg-[#0E131D] border border-slate-800/80 rounded-sm overflow-hidden">
                    <div
                      className="h-full bg-cyan-500"
                      style={{ width: `${Math.min(100, fw.importancePct * 2.4)}%` }}
                    />
                  </div>
                  <div className="text-[11px] text-slate-400">{fw.description}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Cloud Base vs Historical ADS-B Scatter */}
          <div className="lg:col-span-5 bg-[#0B0F17] border border-slate-800 rounded p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-base font-semibold text-white">
                  Cloud Base vs. ADS-B Density
                </h2>
                <div className="flex items-center gap-3 text-[11px]">
                  <span className="text-cyan-400">● Weekday</span>
                  <span className="text-red-400">● Weekend</span>
                </div>
              </div>
              <p className="text-xs text-slate-400 mt-0.5 mb-3">
                Sampled daytime UK observations showing fair-weather weekend convergence
              </p>
            </div>

            <svg viewBox={`0 0 ${scatW} ${scatH}`} className="w-full h-[220px]">
              {[25, 50, 75].map((yVal) => {
                const y = sPadT + sInnerH - (yVal / 100) * sInnerH;
                return (
                  <g key={yVal}>
                    <line x1={sPadL} y1={y} x2={scatW - sPadR} y2={y} stroke="#1E293B" strokeWidth="1" />
                    <text x={sPadL - 6} y={y + 3} textAnchor="end" fill="#64748B" fontSize="10" fontFamily="JetBrains Mono">
                      {yVal}
                    </text>
                  </g>
                );
              })}

              {[1000, 3000, 5000, 7000].map((cb) => {
                const x = sPadL + (Math.min(8000, cb) / 8000) * sInnerW;
                return (
                  <g key={cb}>
                    <line x1={x} y1={sPadT} x2={x} y2={scatH - sPadB} stroke="#1E293B" strokeDasharray="2 3" strokeWidth="1" />
                    <text x={x} y={scatH - 8} textAnchor="middle" fill="#64748B" fontSize="10" fontFamily="JetBrains Mono">
                      {cb / 1000}k ft
                    </text>
                  </g>
                );
              })}

              {metrics.scatterSample.map((pt, idx) => {
                const x = sPadL + (Math.min(8000, Math.max(200, pt.cloudBaseFt)) / 8000) * sInnerW;
                const y = sPadT + sInnerH - (pt.actualCongestion / 100) * sInnerH;
                return (
                  <circle
                    key={idx}
                    cx={x}
                    cy={y}
                    r={3.2}
                    fill={pt.isWeekend ? '#EF4444' : '#06B6D4'}
                    fillOpacity={0.78}
                  >
                    <title>
                      {pt.region} · {pt.cloudBaseFt} ft · {pt.gustKt} kt gusts · {pt.actualCongestion}/100
                    </title>
                  </circle>
                );
              })}
            </svg>

            <p className="mt-3 text-[11px] text-slate-500 border-t border-slate-800/70 pt-2.5 leading-relaxed">
              Pre-flight situational awareness & historical trend modeling only; not for operational navigation, ATC separation, or certified flight safety decisions.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
