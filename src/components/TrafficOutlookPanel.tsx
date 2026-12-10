import { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, FileText } from 'lucide-react';
import { buildTrafficOutlook, trafficOutlookAsText, type TrafficOutlookInput } from '../utils/trafficSummary';

const LEVEL_STYLE: Record<string, string> = {
  Low: 'text-emerald-300 border-emerald-700/60 bg-emerald-950/40',
  Moderate: 'text-amber-200 border-amber-700/60 bg-amber-950/40',
  High: 'text-orange-300 border-orange-700/60 bg-orange-950/40',
  Severe: 'text-red-300 border-red-700/60 bg-red-950/40',
};

const LEVEL_LABEL: Record<string, string> = {
  Low: 'Light',
  Moderate: 'Moderate',
  High: 'Busy',
  Severe: 'Very busy',
};

/** Floating, collapsible plain-English outlook for the forecast day, shown over the map. */
export function TrafficOutlookPanel(props: TrafficOutlookInput) {
  const [open, setOpen] = useState(true);
  const [copied, setCopied] = useState(false);

  const outlook = useMemo(
    () => buildTrafficOutlook(props),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      props.sectors,
      props.sectorForecasts,
      props.targetDateIso,
      props.policyMode,
      props.activeTargetDateEvents,
      props.calendarStatus,
    ],
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(trafficOutlookAsText(outlook));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard can be blocked on file:// pages; ignore */
    }
  };

  return (
    // Fills the space between the coordinate badge and the map legend, scrolling inside.
    <div className="absolute top-14 bottom-14 left-3 z-20 w-[min(380px,calc(100%-24px))] flex flex-col pointer-events-none">
      <div className="pointer-events-auto max-h-full flex flex-col bg-[#0E131D]/95 border border-slate-800 rounded shadow-xl text-slate-200">
        <div className="flex items-center gap-2 px-3 py-2">
          <FileText className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="flex-1 flex items-center justify-between text-left"
            aria-expanded={open}
          >
            <span className="font-display text-xs font-semibold tracking-wider uppercase">
              Traffic outlook
              <span className="ml-2 normal-case tracking-normal font-normal text-slate-400 font-mono-tabular">
                {outlook.windowLabel}
              </span>
            </span>
            {open ? (
              <ChevronUp className="w-4 h-4 text-slate-400" />
            ) : (
              <ChevronDown className="w-4 h-4 text-slate-400" />
            )}
          </button>
          {open && (
            <button
              type="button"
              onClick={() => void copy()}
              title="Copy the outlook as text"
              className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>

        {open && (
          <div className="min-h-0 overflow-y-auto px-3 pb-3 space-y-3 text-xs leading-relaxed">
            <p className="text-slate-100">{outlook.headline}</p>
            {outlook.regions.map((r) => (
              <div key={r.region} className="border-t border-slate-800 pt-2">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="font-semibold text-white">{r.region}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[10px] font-mono-tabular whitespace-nowrap ${LEVEL_STYLE[r.level]}`}
                  >
                    {LEVEL_LABEL[r.level]} · peak index {r.peakMeanScore}
                  </span>
                </div>
                <p className="text-slate-300">{r.text}</p>
              </div>
            ))}
            <p className="border-t border-slate-800 pt-2 text-[10px] text-slate-500">{outlook.caveat}</p>
          </div>
        )}
      </div>
    </div>
  );
}
