import { useCallback, useEffect, useRef, useState } from 'react';
import { LocateFixed, Minus, Plus } from 'lucide-react';
import {
  getLowerAirspaceStyle,
  type AltitudeBandId,
  type LowerAirspaceVolume,
  type SectorHourForecast,
  type UkSector,
  volumeIntersectsAltitudeBand,
} from '../shared/ukAirspace';
import { findNearestSector, formatLatLngAviation, scoreToHex, scoreToRgb } from '../utils/congestionColor';
import { drawAirproxRiskCells, type AirproxRiskCell } from '../utils/airproxRisk';

interface UkFallbackRadarMapProps {
  sectors: UkSector[];
  sectorForecasts: Record<string, SectorHourForecast[]>;
  selectedHourUtc: number;
  altitudeBand: AltitudeBandId;
  showHeatmap: boolean;
  showAirfields: boolean;
  showChokepoints: boolean;
  showLowerAirspace: boolean;
  lowerAirspaceVolumes: LowerAirspaceVolume[];
  selectedSectorId: string;
  onSelectSector: (sectorId: string) => void;
  focusTrigger?: number;
  fallbackReason?: string;
  airproxRiskCells?: AirproxRiskCell[];
  lightMap?: boolean;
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
const DEFAULT_CENTER = {
  lat: (MIN_LAT + MAX_LAT) / 2,
  lng: (MIN_LNG + MAX_LNG) / 2,
};
const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
const COS_MID = Math.cos((54 * Math.PI) / 180);

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function clampCenter(lat: number, lng: number) {
  return {
    lat: clamp(lat, 49.0, 59.5),
    lng: clamp(lng, -9.5, 3.2),
  };
}

function getScale(w: number, h: number, zoom: number): number {
  const padX = 48;
  const padY = 32;
  const usableW = Math.max(100, w - padX * 2);
  const usableH = Math.max(100, h - padY * 2);
  const spanLng = (MAX_LNG - MIN_LNG) * COS_MID;
  const spanLat = MAX_LAT - MIN_LAT;
  return Math.min(usableW / spanLng, usableH / spanLat) * zoom;
}

function projectPoint(lat: number, lng: number, w: number, h: number, zoom: number, center: { lat: number; lng: number }) {
  const scale = getScale(w, h, zoom);
  return {
    x: w / 2 + (lng - center.lng) * COS_MID * scale,
    y: h / 2 + (center.lat - lat) * scale,
  };
}

function unprojectPoint(x: number, y: number, w: number, h: number, zoom: number, center: { lat: number; lng: number }) {
  const scale = getScale(w, h, zoom);
  return {
    lat: center.lat - (y - h / 2) / scale,
    lng: center.lng + (x - w / 2) / (COS_MID * scale),
  };
}

export function UkFallbackRadarMap({
  sectors,
  sectorForecasts,
  selectedHourUtc,
  altitudeBand,
  showHeatmap,
  showAirfields,
  showChokepoints,
  showLowerAirspace,
  lowerAirspaceVolumes,
  selectedSectorId,
  onSelectSector,
  focusTrigger = 0,
  fallbackReason,
  airproxRiskCells,
  lightMap = false,
}: UkFallbackRadarMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    startCenter: { lat: number; lng: number };
  }>({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    startCenter: DEFAULT_CENTER,
  });

  const [zoom, setZoom] = useState<number>(1);
  const [center, setCenter] = useState<{ lat: number; lng: number }>(DEFAULT_CENTER);
  const [isDragging, setIsDragging] = useState(false);
  const [hoverCoord, setHoverCoord] = useState<string>('54.300°N  003.150°W');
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

  useEffect(() => {
    if (focusTrigger === 0) return;
    const target = sectors.find((s) => s.id === selectedSectorId);
    if (target) {
      setCenter(clampCenter(target.lat, target.lng));
      setZoom((prev) => Math.max(prev, 3.0));
    }
  }, [focusTrigger, sectors, selectedSectorId]);

  const zoomAtPoint = useCallback(
    (nextZoomRaw: number, anchorX: number, anchorY: number) => {
      const nextZoom = clamp(Number(nextZoomRaw.toFixed(2)), MIN_ZOOM, MAX_ZOOM);
      if (nextZoom === zoom) return;

      if (nextZoom <= 1.01) {
        setZoom(1);
        setCenter(DEFAULT_CENTER);
        return;
      }

      const anchorLatLng = unprojectPoint(anchorX, anchorY, size.width, size.height, zoom, center);
      const nextScale = getScale(size.width, size.height, nextZoom);
      const nextCenterLng = anchorLatLng.lng - (anchorX - size.width / 2) / (COS_MID * nextScale);
      const nextCenterLat = anchorLatLng.lat + (anchorY - size.height / 2) / nextScale;
      setZoom(nextZoom);
      setCenter(clampCenter(nextCenterLat, nextCenterLng));
    },
    [center, size.height, size.width, zoom]
  );

  const handleZoomButton = useCallback(
    (factor: number) => {
      zoomAtPoint(zoom * factor, size.width / 2, size.height / 2);
    },
    [size.height, size.width, zoom, zoomAtPoint]
  );

  const handleResetUk = useCallback(() => {
    setZoom(1);
    setCenter(DEFAULT_CENTER);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width, height } = size;
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Dark radar or light chart-style palette for sea, land, coast and graticule
    const palette = lightMap
      ? { sea: '#DCE8F2', land: '#F7F5EE', coast: '#8DA2B8', grid: 'rgba(100, 116, 139, 0.28)' }
      : { sea: '#07090E', land: '#0E1522', coast: '#263449', grid: 'rgba(30, 41, 59, 0.55)' };

    ctx.fillStyle = palette.sea;
    ctx.fillRect(0, 0, width, height);

    // Subtle lat/lon radar graticule (finer 1° grid when zoomed in)
    const gridStep = zoom >= 2.5 ? 1 : 2;
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1;
    for (let lat = 49; lat <= 60; lat += gridStep) {
      const a = projectPoint(lat, -10, width, height, zoom, center);
      const b = projectPoint(lat, 4, width, height, zoom, center);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    for (let lng = -10; lng <= 4; lng += gridStep) {
      const a = projectPoint(49, lng, width, height, zoom, center);
      const b = projectPoint(60, lng, width, height, zoom, center);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    const drawPoly = (pts: Array<[number, number]>, fill: string, stroke: string) => {
      ctx.beginPath();
      pts.forEach(([lat, lng], i) => {
        const p = projectPoint(lat, lng, width, height, zoom, center);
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

    drawPoly(GB_COASTLINE, palette.land, palette.coast);
    drawPoly(NI_COASTLINE, palette.land, palette.coast);

    const activeAirspace =
      showLowerAirspace && lowerAirspaceVolumes.length > 0
        ? lowerAirspaceVolumes.filter((v) => volumeIntersectsAltitudeBand(v, altitudeBand))
        : [];

    // Subtle airspace polygon fills beneath the traffic heatmap
    if (activeAirspace.length > 0) {
      for (const vol of activeAirspace) {
        const style = getLowerAirspaceStyle(vol.type, lightMap);
        for (const ring of vol.rings) {
          if (ring.length < 3) continue;
          ctx.beginPath();
          for (let i = 0; i < ring.length; i++) {
            const p = projectPoint(ring[i][0], ring[i][1], width, height, zoom, center);
            if (i === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          }
          ctx.closePath();
          ctx.fillStyle = style.fill;
          ctx.fill();
        }
      }
    }

    if (showHeatmap) {
      const pts = sectors.map((s) => {
        const p = projectPoint(s.lat, s.lng, width, height, zoom, center);
        const score = sectorForecasts[s.id]?.[selectedHourUtc]?.bands[altitudeBand]?.congestionScore ?? 15;
        return { sector: s, x: p.x, y: p.y, score };
      });

      const downscale = 0.45;
      const rw = Math.max(80, Math.round(width * downscale));
      const rh = Math.max(80, Math.round(height * downscale));
      const off = document.createElement('canvas');
      off.width = rw;
      off.height = rh;
      const octx = off.getContext('2d');
      if (octx) {
        const img = octx.createImageData(rw, rh);
        const data = img.data;
        // Tighter ~13–18 nm spatial kernel in map-degree space so intense traffic cores stay compact for route avoidance
        const mapScale = getScale(width, height, zoom);
        const corePx = Math.max(14, Math.min(72, mapScale * 0.28)) * downscale;
        const sigmaSq = corePx * corePx;

        for (let py = 0; py < rh; py++) {
          for (let px = 0; px < rw; px++) {
            let wScore = 0;
            let wSum = 0;
            let maxW = 0;
            for (let i = 0; i < pts.length; i++) {
              const p = pts[i];
              const dx = px - p.x * downscale;
              const dy = py - p.y * downscale;
              const d2 = dx * dx + dy * dy;
              if (d2 > sigmaSq * 5.5) continue;
              const w = Math.exp(-d2 / sigmaSq);
              if (w > maxW) maxW = w;
              // Emphasize intense traffic cores slightly so nearby quiet nodes don't dilute hotspots
              const peakBias = w * (0.7 + 0.6 * (p.score / 100));
              wScore += p.score * peakBias;
              wSum += peakBias;
            }
            if (wSum < 0.015 || maxW < 0.04) continue;
            const score = wScore / wSum;
            const { r, g, b } = scoreToRgb(score);
            const coreFalloff = Math.pow(Math.min(1, maxW * 1.35), 1.15);
            const alpha = Math.round(255 * Math.min(0.82, coreFalloff * (0.28 + 0.54 * (score / 100))));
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

      // Precise avoidance perimeter rings around High (>=52) and Severe (>=76) cores when zoomed in
      if (zoom >= 1.6) {
        const ringPx = Math.max(12, Math.min(68, getScale(width, height, zoom) * 0.22));
        for (const p of pts) {
          if (p.score < 52) continue;
          const isSevere = p.score >= 76;
          ctx.save();
          ctx.beginPath();
          ctx.arc(p.x, p.y, ringPx, 0, Math.PI * 2);
          ctx.strokeStyle = isSevere ? 'rgba(239, 68, 68, 0.72)' : 'rgba(249, 115, 22, 0.58)';
          ctx.lineWidth = isSevere ? 1.5 : 1.1;
          ctx.setLineDash([4, 3]);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    if (airproxRiskCells && airproxRiskCells.length > 0) {
      drawAirproxRiskCells(ctx, airproxRiskCells, (lat, lng) => projectPoint(lat, lng, width, height, zoom, center));
    }

    if (showChokepoints) {
      const ringScale = Math.min(1.6, 0.85 + zoom * 0.15);
      for (const s of sectors) {
        if (s.tmaPinchFactor >= 0.78 || s.id === selectedSectorId) {
          const p = projectPoint(s.lat, s.lng, width, height, zoom, center);
          const isSel = s.id === selectedSectorId;
          ctx.save();
          ctx.beginPath();
          ctx.arc(p.x, p.y, (isSel ? 16 : 11) * ringScale, 0, Math.PI * 2);
          ctx.strokeStyle = isSel ? 'rgba(6, 182, 212, 0.95)' : 'rgba(245, 158, 11, 0.5)';
          ctx.lineWidth = isSel ? 1.5 : 1;
          ctx.setLineDash([3, 2]);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // Crisp UK AIP <= 5,000 ft airspace boundaries drawn above heatmap so edges stay legible
    if (activeAirspace.length > 0) {
      for (const vol of activeAirspace) {
        const style = getLowerAirspaceStyle(vol.type, lightMap);
        ctx.save();
        ctx.strokeStyle = style.stroke;
        ctx.lineWidth = style.lineWidth;
        if (style.dashed) {
          ctx.setLineDash([4, 3]);
        }
        for (const ring of vol.rings) {
          if (ring.length < 3) continue;
          ctx.beginPath();
          for (let i = 0; i < ring.length; i++) {
            const p = projectPoint(ring[i][0], ring[i][1], width, height, zoom, center);
            if (i === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          }
          ctx.closePath();
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  }, [size, zoom, center, sectors, sectorForecasts, selectedHourUtc, altitudeBand, showHeatmap, showChokepoints, showLowerAirspace, lowerAirspaceVolumes, selectedSectorId, airproxRiskCells, lightMap]);

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.22 : 1 / 1.22;
    zoomAtPoint(zoom * factor, x, y);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      startCenter: center,
    };
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      if (Math.hypot(dx, dy) > 4) {
        dragRef.current.moved = true;
      }
      const scale = getScale(size.width, size.height, zoom);
      const nextLng = dragRef.current.startCenter.lng - dx / (COS_MID * scale);
      const nextLat = dragRef.current.startCenter.lat + dy / scale;
      setCenter(clampCenter(nextLat, nextLng));
      return;
    }

    const pt = unprojectPoint(x, y, size.width, size.height, zoom, center);
    setHoverCoord(formatLatLngAviation(pt.lat, pt.lng));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const wasClick = !dragRef.current.moved;
    dragRef.current.active = false;
    setIsDragging(false);

    if (wasClick) {
      const rect = e.currentTarget.getBoundingClientRect();
      const pt = unprojectPoint(e.clientX - rect.left, e.clientY - rect.top, size.width, size.height, zoom, center);
      const nearest = findNearestSector(pt.lat, pt.lng, sectors);
      if (nearest) {
        onSelectSector(nearest.id);
      }
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const rect = e.currentTarget.getBoundingClientRect();
    zoomAtPoint(zoom * 1.6, e.clientX - rect.left, e.clientY - rect.top);
  };

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={handleDoubleClick}
      className={`absolute inset-0 ${lightMap ? 'bg-[#DCE8F2]' : 'bg-[#07090E]'} overflow-hidden select-none touch-none ${
        isDragging ? 'cursor-grabbing' : 'cursor-crosshair'
      }`}
    >
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full pointer-events-none" />

      {showAirfields &&
        sectors.map((sector) => {
          const p = projectPoint(sector.lat, sector.lng, size.width, size.height, zoom, center);
          if (p.x < -40 || p.x > size.width + 40 || p.y < -40 || p.y > size.height + 40) {
            return null;
          }
          const score = sectorForecasts[sector.id]?.[selectedHourUtc]?.bands[altitudeBand]?.congestionScore ?? 0;
          const isSelected = sector.id === selectedSectorId;
          const color = scoreToHex(score);
          const showLabel = isSelected || zoom >= 2.0 || sector.tmaPinchFactor >= 0.88;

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
              {showLabel && (
                <span
                  className={`mt-1 block px-1 py-0.5 text-[10px] font-mono-tabular leading-none rounded border ${
                    lightMap
                      ? isSelected
                        ? 'bg-white/95 border-cyan-600 text-cyan-800'
                        : 'bg-white/90 border-slate-300 text-slate-700'
                      : isSelected
                        ? 'bg-[#07090E]/90 border-cyan-500 text-cyan-200'
                        : 'bg-[#07090E]/90 border-slate-800 text-slate-300'
                  } whitespace-nowrap`}
                >
                  {zoom >= 2.0 || isSelected ? `${sector.icaoOrCode} · ${score}` : sector.icaoOrCode}
                </span>
              )}
            </button>
          );
        })}

      <div className="absolute top-3 left-3 flex items-center gap-2 pointer-events-none">
        <div className="px-2.5 py-1.5 bg-[#0E131D]/90 border border-slate-800 rounded text-xs text-slate-300 font-mono-tabular">
          {hoverCoord}
        </div>
        <div className="px-2 py-1.5 bg-[#0E131D]/90 border border-slate-800 rounded text-xs text-cyan-300 font-mono-tabular">
          {zoom.toFixed(1)}×
        </div>
      </div>

      {showLowerAirspace && lowerAirspaceVolumes.length > 0 && (
        <div
          className={`absolute bottom-3 left-3 px-2.5 py-1.5 border rounded text-[11px] flex flex-wrap items-center gap-x-3 gap-y-1 pointer-events-none ${
            lightMap ? 'bg-white/90 border-slate-300 text-slate-700' : 'bg-[#0E131D]/90 border-slate-800 text-slate-300'
          }`}
        >
          <span className={`font-medium ${lightMap ? 'text-slate-500' : 'text-slate-400'}`}>AIP ≤5,000 ft + MATZ:</span>
          {[
            { label: 'CTR/CTA/TMA', dark: 'bg-sky-400', light: 'bg-sky-700' },
            { label: 'MATZ', dark: 'bg-slate-100', light: 'bg-slate-900' },
            { label: 'Danger/Prohib', dark: 'bg-rose-400', light: 'bg-rose-600' },
            { label: 'Restricted', dark: 'bg-orange-400', light: 'bg-orange-700' },
            { label: 'TMZ/RMZ/Other', dark: 'bg-violet-400', light: 'bg-violet-700' },
          ].map((item) => (
            <span key={item.label} className="inline-flex items-center gap-1">
              <span className={`w-2.5 h-0.5 inline-block ${lightMap ? item.light : item.dark}`} /> {item.label}
            </span>
          ))}
        </div>
      )}

      <div className="absolute top-3 right-3 flex items-start gap-2">
        {fallbackReason && (
          <div className="px-3 py-1.5 bg-[#0E131D]/95 border border-slate-800 rounded text-xs text-slate-400 pointer-events-none">
            UK Vector Radar Mode · {fallbackReason}
          </div>
        )}
        <div className="flex flex-col bg-[#0E131D]/95 border border-slate-800 rounded overflow-hidden">
          <button
            type="button"
            onClick={() => handleZoomButton(1.45)}
            disabled={zoom >= MAX_ZOOM}
            className="p-2 text-slate-300 hover:text-white hover:bg-slate-800/80 disabled:opacity-40 transition-colors border-b border-slate-800"
            title="Zoom in (or scroll wheel)"
            aria-label="Zoom in"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => handleZoomButton(1 / 1.45)}
            disabled={zoom <= MIN_ZOOM}
            className="p-2 text-slate-300 hover:text-white hover:bg-slate-800/80 disabled:opacity-40 transition-colors border-b border-slate-800"
            title="Zoom out"
            aria-label="Zoom out"
          >
            <Minus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleResetUk}
            className="p-2 text-slate-300 hover:text-cyan-300 hover:bg-slate-800/80 transition-colors"
            title="Reset UK view"
            aria-label="Reset UK view"
          >
            <LocateFixed className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
