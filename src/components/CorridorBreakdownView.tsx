import { useMemo, useState } from 'react';
import { ArrowDownUp, MapPin, Search } from 'lucide-react';
import {
  ALTITUDE_BANDS,
  type AltitudeBandId,
  type SectorHourForecast,
  type UkSector,
} from '../shared/ukAirspace';
import { flightCategoryStyle, scoreToHex, scoreToTextClass } from '../utils/congestionColor';

interface CorridorBreakdownViewProps {
  sectors: UkSector[];
  sectorForecasts: Record<string, SectorHourForecast[]>;
  selectedHourUtc: number;
  onChangeHourUtc: (hour: number) => void;
  altitudeBand: AltitudeBandId;
  onChangeAltitudeBand: (band: AltitudeBandId) => void;
  onInspectSectorOnMap: (sectorId: string) => void;
  targetDateIso: string;
  targetDayName: string;
}

type SortKey = 'score' | 'aircraft' | 'cloudBase' | 'gust' | 'name';

export function CorridorBreakdownView({
  sectors,
  sectorForecasts,
  selectedHourUtc,
  onChangeHourUtc,
  altitudeBand,
  onChangeAltitudeBand,
  onInspectSectorOnMap,
  targetDateIso,
  targetDayName,
}: CorridorBreakdownViewProps) {
  const [query, setQuery] = useState('');
  const [regionFilter, setRegionFilter] = useState<string>('ALL');
  const [sortKey, setSortKey] = useState<SortKey>('score');
  const [sortAsc, setSortAsc] = useState(false);

  const regions = useMemo(() => {
    const set = new Set<string>(sectors.map((s) => s.region));
    return ['ALL', ...Array.from(set)];
  }, [sectors]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const mapped = sectors
      .map((sector) => {
        const forecast = sectorForecasts[sector.id]?.[selectedHourUtc];
        const band = forecast?.bands[altitudeBand];
        return { sector, forecast, band };
      })
      .filter((item) => {
        if (!item.forecast || !item.band) return false;
        if (regionFilter !== 'ALL' && item.sector.region !== regionFilter) return false;
        if (q) {
          const hay = `${item.sector.icaoOrCode} ${item.sector.name} ${item.sector.region} ${item.sector.category}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

    mapped.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case 'score':
          cmp = (a.band?.congestionScore ?? 0) - (b.band?.congestionScore ?? 0);
          break;
        case 'aircraft':
          cmp = (a.band?.projectedAircraft ?? 0) - (b.band?.projectedAircraft ?? 0);
          break;
        case 'cloudBase':
          cmp = (a.forecast?.weather.cloudBaseFt ?? 0) - (b.forecast?.weather.cloudBaseFt ?? 0);
          break;
        case 'gust':
          cmp = (a.forecast?.weather.gustKt ?? 0) - (b.forecast?.weather.gustKt ?? 0);
          break;
        case 'name':
          cmp = a.sector.name.localeCompare(b.sector.name);
          break;
      }
      return sortAsc ? cmp : -cmp;
    });

    return mapped;
  }, [altitudeBand, query, regionFilter, sectorForecasts, sectors, selectedHourUtc, sortAsc, sortKey]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortAsc(key === 'name');
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#07090E] p-4 md:p-6">
      <div className="max-w-[1280px] mx-auto space-y-5">
        {/* Header & Filter Bar */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-4 border-b border-slate-800">
          <div>
            <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
              UK Sector & Corridor Congestion Breakdown
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              {targetDayName} {targetDateIso} · {String(selectedHourUtc).padStart(2, '0')}:00 UTC ·{' '}
              {ALTITUDE_BANDS.find((b) => b.id === altitudeBand)?.label} · {rows.length} of {sectors.length} sectors
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Altitude Band Switch */}
            <div className="flex items-center p-1 bg-[#0E131D] border border-slate-800 rounded">
              {ALTITUDE_BANDS.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => onChangeAltitudeBand(b.id)}
                  className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap ${
                    altitudeBand === b.id
                      ? 'bg-cyan-500/15 text-cyan-200 font-medium'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {b.shortLabel}
                </button>
              ))}
            </div>

            {/* UTC Hour Stepper */}
            <select
              aria-label="Filter UTC hour"
              value={selectedHourUtc}
              onChange={(e) => onChangeHourUtc(Number(e.target.value))}
              className="px-3 py-2 text-xs font-mono-tabular bg-[#0E131D] border border-slate-800 rounded text-slate-200 focus:outline-none focus:border-cyan-500"
            >
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, '0')}:00 UTC
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Search & Region Filter */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search ICAO, airfield, or corridor..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-[#0E131D] border border-slate-800 rounded text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1 sm:pb-0">
            {regions.map((reg) => (
              <button
                key={reg}
                type="button"
                onClick={() => setRegionFilter(reg)}
                className={`px-3 py-1.5 text-xs rounded border transition-colors whitespace-nowrap shrink-0 ${
                  regionFilter === reg
                    ? 'bg-cyan-500/15 border-cyan-500/60 text-cyan-200'
                    : 'bg-[#0E131D] border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {reg === 'ALL' ? 'All UK Regions' : reg}
              </button>
            ))}
          </div>
        </div>

        {/* High-Density Data Table */}
        <div className="border border-slate-800 rounded bg-[#0B0F17] overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800 bg-[#0E131D] text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-3 px-4">
                  <button
                    type="button"
                    onClick={() => toggleSort('name')}
                    className="inline-flex items-center gap-1 hover:text-slate-200 whitespace-nowrap"
                  >
                    Sector / Airfield
                    <ArrowDownUp className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-3 px-3">Region</th>
                <th className="py-3 px-3 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('score')}
                    className="inline-flex items-center gap-1 hover:text-slate-200 whitespace-nowrap"
                  >
                    Congestion
                    <ArrowDownUp className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-3 px-3 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('aircraft')}
                    className="inline-flex items-center gap-1 hover:text-slate-200 whitespace-nowrap"
                  >
                    Est. Traffic (90% CI)
                    <ArrowDownUp className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-3 px-3">Flight Cat</th>
                <th className="py-3 px-3 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('cloudBase')}
                    className="inline-flex items-center gap-1 hover:text-slate-200 whitespace-nowrap"
                  >
                    Cloud Base
                    <ArrowDownUp className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-3 px-3 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('gust')}
                    className="inline-flex items-center gap-1 hover:text-slate-200 whitespace-nowrap"
                  >
                    Wind / Gust
                    <ArrowDownUp className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-3 px-4 text-right">Map</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-xs">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400">
                    No UK sectors match your current search or region filter.
                  </td>
                </tr>
              ) : (
                rows.map(({ sector, forecast, band }) => {
                  if (!forecast || !band) return null;
                  const cat = flightCategoryStyle(forecast.flightCategory);
                  const barColor = scoreToHex(band.congestionScore);

                  return (
                    <tr key={sector.id} className="hover:bg-[#111827] transition-colors">
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-2">
                          <span className="font-mono-tabular font-semibold text-cyan-400 w-16 shrink-0">
                            {sector.icaoOrCode}
                          </span>
                          <div>
                            <div className="font-medium text-slate-100">{sector.name}</div>
                            <div className="text-[11px] text-slate-400">{sector.category}</div>
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">{sector.region}</td>
                      <td className="py-2.5 px-3 text-right">
                        <div className="inline-flex items-center gap-2 justify-end">
                          <div className="w-16 h-1.5 bg-slate-800 rounded-sm overflow-hidden">
                            <div
                              className="h-full"
                              style={{ width: `${band.congestionScore}%`, backgroundColor: barColor }}
                            />
                          </div>
                          <span className={`font-mono-tabular font-semibold w-8 ${scoreToTextClass(band.congestionScore)}`}>
                            {band.congestionScore}
                          </span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-tabular text-slate-200 whitespace-nowrap">
                        <span>{band.projectedAircraft} ac/25nm</span>{' '}
                        <span className="text-slate-400">
                          ({band.projectedAircraftLow}–{band.projectedAircraftHigh})
                        </span>
                      </td>
                      <td className={`py-2.5 px-3 font-medium whitespace-nowrap ${cat.textClass}`}>
                        {cat.symbol} {forecast.flightCategory}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-tabular text-slate-200 whitespace-nowrap">
                        {forecast.weather.cloudBaseFt.toLocaleString()} ft
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-tabular text-slate-200 whitespace-nowrap">
                        {forecast.weather.windKt.toFixed(0)} / {forecast.weather.gustKt.toFixed(0)} kt
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => onInspectSectorOnMap(sector.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 bg-[#0E131D] text-slate-200 hover:border-cyan-500 hover:text-cyan-200 transition-colors whitespace-nowrap"
                        >
                          <MapPin className="w-3 h-3" />
                          <span>Inspect</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
