import { useEffect, useRef, useState } from 'react';
import type { AltitudeBandId, SectorHourForecast, UkSector } from '../shared/ukAirspace';
import { formatLatLngAviation, scoreToHex, scoreToRgb } from '../utils/congestionColor';

interface UkFallbackRadarMapProps {
  sectors: UkSector[];
  sectorForecasts: Record<string, SectorHourForecast[]>;
  selectedHourUtc: number;
  altitudeBand: AltitudeBandId;
  showHeatmap: boolean;
  showAirfields: boolean;
  showChokepoints: boolean;
  selectedSectorId: string;
  onSelectSector: (sectorId: string) => void;
  fallbackReason?: string;
}

// Simplified high-accuracy UK & Ireland coastlines (lat, lng) for offline radar fallback
const GB_COASTLINE: Array<[number, number]> = [
  [50.07, -5.71], [50.14, -5.06], [50.36, -4.14], [50.22, -3.65], [50.61, -3.38],
  [50.56, -2.45], [50.72, -1.78], [50.79, -1.09], [50.82, -0.32], [50.89, 0.56],
  [51.14, 1.39], [51.39, 1.44], [51.48, 0.72], [51.85, 1.29], [52.48, 1.76],
  [52.96, 1.15], [52.92, 0.48], [53.26, 0.34], [53.75, 0.14], [54.28, -0.39],
  [54.69, -1.19], [55.02, -1.42], [55.77, -2.01], [56.01, -2.51], [56.05, -3.35],
  [56.28, -2.61], [56.82, -2.28], [57.53, -1.78], [57.69, -3.51], [57.51, -4.22],
  [58.64, -3.03], [58.59, -5.01], [57.89, -5.72], [56.92, -5.98], [55.82, -5.68],
  [55.31, -4.85], [54.82, -4.45], [54.89, -3.35], [54.49, -3.61], [53.85, -3.05],
  [53.39, -3.06], [53.32, -4.64], [52.81, -4.75], [52.41, -4.09], [51.99, -5.08],
  [51.69, -5.18], [51.48, -3.17], [51.21, -3.48], [51.19, -4.15], [50.69, -4.69],
  [50.07, -5.71],
];

const NI_COASTLINE: Array<[number, number]> = [
  [55.21, -6.95], [55.25, -6.18], [54.85, -5.81], [54.66, -5.52], [54.22, -5.89],
  [54.03, -6.28], [54.26, -6.72], [54.15, -7.45], [54.45, -8.09], [54.78, -7.58],
  [55.05, -7.29], [55.21, -6.95],
];

const MIN_LAT = 49.7;
const MAX_LAT = 58.9;
const MIN_LNG = -8.4;
const MAX_LNG = 2.1;

export function UkFallbackRadarMap({
  sectors,
  sectorForecasts,
  selectedHourUtc,
  altitudeBand,
  showHeatmap,
  showAirfields,
  showChokepoints,
  selectedSectorId,
  onSelectSector,
  fallbackReason,
}: UkFallbackRadarMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hoverCoord, setHoverCoord] = useState<string>('53.600°N  002.400°W');
  const [size, setSize] = useState({ width: 900, height: 640 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setSize({ width: Math.round(rect.width), height: Math.round(rect.height) });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const project = (lat: number, lng: number, w: number, h: number) => {
    const padX = 48;
    const padY = 32;
    const usableW = Math.max(100, w - padX * 2);
    const usableH = Math.max(100, h - padY * 2);
    const cosMid = Math.cos((54 * Math.PI) / 180);
    const spanLng = (MAX_LNG - MIN_LNG) * cosMid;
    const spanLat = MAX_LAT - MIN_LAT;
    const scale = Math.min(usableW / spanLng, usableH / spanLat);
    const offsetX = (w - spanLng * scale) / 2;
    const offsetY = (h - spanLat * scale) / 2;

    const x = offsetX + (lng - MIN_LNG) * cosMid * scale;
    const y = offsetY + (MAX_LAT - lat) * scale;
    return { x, y };
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width, height } = size;
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#07090E';
    ctx.fillRect(0, 0, width, height);

    // Subtle lat/lon radar graticule
    ctx.strokeStyle = 'rgba(30, 41, 59, 0.55)';
    ctx.lineWidth = 1;
    for (let lat = 50; lat <= 58; lat += 2) {
      const a = project(lat, MIN_LNG, width, height);
      const b = project(lat, MAX_LNG, width, height);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    for (let lng = -8; lng <= 2; lng += 2) {
      const a = project(MIN_LAT, lng, width, height);
      const b = project(MAX_LAT, lng, width, height);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    const drawPoly = (pts: Array<[number, number]>, fill: string, stroke: string) => {
      ctx.beginPath();
      pts.forEach(([lat, lng], i) => {
        const p = project(lat, lng, width, height);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.25;
      ctx.stroke();
    };

    drawPoly(GB_COASTLINE, '#0E1522', '#263449');
    drawPoly(NI_COASTLINE, '#0E1522', '#263449');

    if (showHeatmap) {
      const pts = sectors.map((s) => {
        const p = project(s.lat, s.lng, width, height);
        const score = sectorForecasts[s.id]?.[selectedHourUtc]?.bands[altitudeBand]?.congestionScore ?? 15;
        return { sector: s, x: p.x, y: p.y, score };
      });

      const scale = 0.25;
      const rw = Math.max(40, Math.round(width * scale));
      const rh = Math.max(40, Math.round(height * scale));
      const off = document.createElement('canvas');
      off.width = rw;
      off.height = rh;
      const octx = off.getContext('2d');
      if (octx) {
        const img = octx.createImageData(rw, rh);
        const data = img.data;
        const sigmaSq = Math.pow(Math.min(width, height) * scale * 0.14, 2);

        for (let py = 0; py < rh; py++) {
          for (let px = 0; px < rw; px++) {
            let wScore = 0;
            let wSum = 0;
            let maxW = 0;
            for (let i = 0; i < pts.length; i++) {
              const p = pts[i];
              const dx = px - p.x * scale;
              const dy = py - p.y * scale;
              const d2 = dx * dx + dy * dy;
              if (d2 > sigmaSq * 7) continue;
              const w = Math.exp(-d2 / sigmaSq);
              if (w > maxW) maxW = w;
              wScore += p.score * w;
              wSum += w;
            }
            if (wSum < 0.02) continue;
            const score = wScore / wSum;
            const { r, g, b } = scoreToRgb(score);
            const alpha = Math.round(255 * Math.min(0.72, Math.min(1, maxW * 1.4) * (0.26 + 0.48 * (score / 100))));
            const idx = (py * rw + px) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = alpha;
          }
        }
        octx.putImageData(img, 0, 0);
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(off, 0, 0, width, height);
        ctx.restore();
      }
    }

    if (showChokepoints) {
      for (const s of sectors) {
        if (s.tmaPinchFactor >= 0.78 || s.id === selectedSectorId) {
          const p = project(s.lat, s.lng, width, height);
          const isSel = s.id === selectedSectorId;
          ctx.save();
          ctx.beginPath();
          ctx.arc(p.x, p.y, isSel ? 16 : 11, 0, Math.PI * 2);
          ctx.strokeStyle = isSel ? 'rgba(6, 182, 212, 0.95)' : 'rgba(245, 158, 11, 0.5)';
          ctx.lineWidth = isSel ? 1.5 : 1;
          ctx.setLineDash([3, 2]);
          ctx.stroke();
          ctx.restore();
        }
      }
    }
  }, [size, sectors, sectorForecasts, selectedHourUtc, altitudeBand, showHeatmap, showChokepoints, selectedSectorId]);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const cosMid = Math.cos((54 * Math.PI) / 180);
    const padX = 48;
    const padY = 32;
    const usableW = Math.max(100, size.width - padX * 2);
    const usableH = Math.max(100, size.height - padY * 2);
    const spanLng = (MAX_LNG - MIN_LNG) * cosMid;
    const spanLat = MAX_LAT - MIN_LAT;
    const scale = Math.min(usableW / spanLng, usableH / spanLat);
    const offsetX = (size.width - spanLng * scale) / 2;
    const offsetY = (size.height - spanLat * scale) / 2;
    const lng = MIN_LNG + (x - offsetX) / (cosMid * scale);
    const lat = MAX_LAT - (y - offsetY) / scale;
    setHoverCoord(formatLatLngAviation(lat, lng));
  };

  return (
    <div
      ref={containerRef}
      onMouseMove={handleMouseMove}
      className="absolute inset-0 bg-[#07090E] overflow-hidden cursor-crosshair select-none"
    >
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />

      {showAirfields &&
        sectors.map((sector) => {
          const p = project(sector.lat, sector.lng, size.width, size.height);
          const score = sectorForecasts[sector.id]?.[selectedHourUtc]?.bands[altitudeBand]?.congestionScore ?? 0;
          const isSelected = sector.id === selectedSectorId;
          const color = scoreToHex(score);

          return (
            <button
              key={sector.id}
              type="button"
              onClick={() => onSelectSector(sector.id)}
              style={{ left: `${p.x}px`, top: `${p.y}px` }}
              className="absolute -translate-x-1/2 -translate-y-1/2 group focus-visible:outline-none"
              title={`${sector.icaoOrCode} · ${sector.name} (${score}/100)`}
            >
              <span
                className={`block w-2.5 h-2.5 rounded-full border transition-transform duration-150 ${
                  isSelected ? 'scale-150 border-cyan-300' : 'border-slate-950 group-hover:scale-125'
                }`}
                style={{ backgroundColor: color }}
              />
              {(isSelected || sector.tmaPinchFactor >= 0.88) && (
                <span
                  className={`mt-1 block px-1 py-0.5 text-[10px] font-mono-tabular leading-none rounded bg-[#07090E]/90 border ${
                    isSelected ? 'border-cyan-500 text-cyan-200' : 'border-slate-800 text-slate-300'
                  } whitespace-nowrap`}
                >
                  {sector.icaoOrCode}
                </span>
              )}
            </button>
          );
        })}

      <div className="absolute top-3 left-3 px-2.5 py-1.5 bg-[#0E131D]/90 border border-slate-800 rounded text-xs text-slate-300 font-mono-tabular pointer-events-none">
        {hoverCoord}
      </div>

      {fallbackReason && (
        <div className="absolute top-3 right-3 px-3 py-1.5 bg-[#0E131D]/95 border border-slate-800 rounded text-xs text-slate-400">
          UK Vector Radar Mode · {fallbackReason}
        </div>
      )}
    </div>
  );
}
