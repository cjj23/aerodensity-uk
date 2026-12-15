import { useEffect, useRef } from 'react';
import { useMap } from '@vis.gl/react-google-maps';
import {
  getLowerAirspaceStyle,
  type AltitudeBandId,
  type LowerAirspaceVolume,
  type SectorHourForecast,
  type UkSector,
  volumeIntersectsAltitudeBand,
} from '../shared/ukAirspace';
import { scoreToRgb } from '../utils/congestionColor';
import { drawAirproxRiskCells, type AirproxRiskCell } from '../utils/airproxRisk';

export interface SectorPointWithScore {
  sector: UkSector;
  score: number;
  projectedAircraft: number;
}

interface UkCongestionCanvasOverlayProps {
  sectors: UkSector[];
  sectorForecasts: Record<string, SectorHourForecast[]>;
  selectedHourUtc: number;
  altitudeBand: AltitudeBandId;
  showHeatmap: boolean;
  showChokepoints: boolean;
  showLowerAirspace: boolean;
  lowerAirspaceVolumes: LowerAirspaceVolume[];
  selectedSectorId: string;
  airproxRiskCells?: AirproxRiskCell[];
  lightMap?: boolean;
}

// Simplified bounding hull around Great Britain + Northern Ireland to softly mask open sea
// while keeping coastal VFR routes (Channel, Irish Sea, Moray Firth) clearly visible.
const UK_AIRSPACE_ANCHORS: Array<{ lat: number; lng: number; radiusDeg: number }> = [
  { lat: 50.45, lng: -4.8, radiusDeg: 1.15 }, // Cornwall
  { lat: 50.95, lng: -2.4, radiusDeg: 1.5 },  // South West / Dorset
  { lat: 51.25, lng: -0.3, radiusDeg: 1.75 }, // South East / London
  { lat: 52.35, lng: 0.4, radiusDeg: 1.65 },  // East Anglia
  { lat: 52.5, lng: -1.6, radiusDeg: 1.75 },  // Midlands
  { lat: 52.4, lng: -3.9, radiusDeg: 1.45 },  // Wales
  { lat: 53.8, lng: -1.8, radiusDeg: 1.7 },   // North England
  { lat: 55.2, lng: -2.8, radiusDeg: 1.55 },  // Borders
  { lat: 56.4, lng: -4.1, radiusDeg: 1.75 },  // Central / Highlands
  { lat: 57.6, lng: -4.2, radiusDeg: 1.55 },  // North Scotland
  { lat: 54.6, lng: -6.6, radiusDeg: 1.35 },  // Northern Ireland
];

export function UkCongestionCanvasOverlay({
  sectors,
  sectorForecasts,
  selectedHourUtc,
  altitudeBand,
  showHeatmap,
  showChokepoints,
  showLowerAirspace,
  lowerAirspaceVolumes,
  selectedSectorId,
  airproxRiskCells,
  lightMap = false,
}: UkCongestionCanvasOverlayProps) {
  const map = useMap();
  const overlayRef = useRef<google.maps.OverlayView | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const latestDataRef = useRef({
    sectors,
    sectorForecasts,
    selectedHourUtc,
    altitudeBand,
    showHeatmap,
    showChokepoints,
    showLowerAirspace,
    lowerAirspaceVolumes,
    selectedSectorId,
    airproxRiskCells,
    lightMap,
  });

  latestDataRef.current = {
    sectors,
    sectorForecasts,
    selectedHourUtc,
    altitudeBand,
    showHeatmap,
    showChokepoints,
    showLowerAirspace,
    lowerAirspaceVolumes,
    selectedSectorId,
    airproxRiskCells,
    lightMap,
  };

  useEffect(() => {
    if (!map) return;

    class CongestionRadarOverlay extends google.maps.OverlayView {
      private canvas: HTMLCanvasElement;

      constructor() {
        super();
        this.canvas = document.createElement('canvas');
        this.canvas.style.position = 'absolute';
        this.canvas.style.pointerEvents = 'none';
      }

      onAdd(): void {
        const panes = this.getPanes();
        if (panes?.overlayLayer) {
          panes.overlayLayer.appendChild(this.canvas);
        }
        canvasRef.current = this.canvas;
      }

      draw(): void {
        const projection = this.getProjection();
        const div = map?.getDiv();
        if (!projection || !div) return;

        const width = div.clientWidth;
        const height = div.clientHeight;
        if (width === 0 || height === 0) return;

        const bounds = map?.getBounds();
        if (!bounds) return;

        const ne = bounds.getNorthEast();
        const sw = bounds.getSouthWest();
        const topRight = projection.fromLatLngToDivPixel(ne);
        const bottomLeft = projection.fromLatLngToDivPixel(sw);
        if (!topRight || !bottomLeft) return;

        const left = Math.round(bottomLeft.x);
        const top = Math.round(topRight.y);
        const boxW = Math.max(1, Math.round(topRight.x - bottomLeft.x));
        const boxH = Math.max(1, Math.round(bottomLeft.y - topRight.y));

        this.canvas.style.left = `${left}px`;
        this.canvas.style.top = `${top}px`;
        this.canvas.style.width = `${boxW}px`;
        this.canvas.style.height = `${boxH}px`;

        const {
          sectors: curSectors,
          sectorForecasts: curForecasts,
          selectedHourUtc: curHour,
          altitudeBand: curBand,
          showHeatmap: curShowHeat,
          showChokepoints: curShowChoke,
          showLowerAirspace: curShowAirspace,
          lowerAirspaceVolumes: curAirspace,
          selectedSectorId: curSelectedId,
          airproxRiskCells: curRiskCells,
          lightMap: curLightMap,
        } = latestDataRef.current;

        const zoom = map?.getZoom() ?? 6;
        // Higher-resolution offscreen buffer for crisp localized traffic cores
        const scale = 0.45;
        const rw = Math.max(90, Math.round(boxW * scale));
        const rh = Math.max(90, Math.round(boxH * scale));

        if (this.canvas.width !== rw || this.canvas.height !== rh) {
          this.canvas.width = rw;
          this.canvas.height = rh;
        }

        const ctx = this.canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, rw, rh);

        const projectedSectors = curSectors
          .map((s) => {
            const pt = projection.fromLatLngToDivPixel(new google.maps.LatLng(s.lat, s.lng));
            if (!pt) return null;
            const x = (pt.x - left) * scale;
            const y = (pt.y - top) * scale;
            const entry = curForecasts[s.id]?.[curHour];
            const score = entry?.bands[curBand]?.congestionScore ?? 15;
            return { sector: s, x, y, score };
          })
          .filter((item): item is NonNullable<typeof item> => item !== null);

        if (curShowHeat && projectedSectors.length > 0) {
          const projectedMasks = UK_AIRSPACE_ANCHORS.map((m) => {
            const pt = projection.fromLatLngToDivPixel(new google.maps.LatLng(m.lat, m.lng));
            const edge = projection.fromLatLngToDivPixel(new google.maps.LatLng(m.lat, m.lng + m.radiusDeg));
            if (!pt || !edge) return null;
            return {
              x: (pt.x - left) * scale,
              y: (pt.y - top) * scale,
              rSq: Math.pow(Math.max(12, Math.abs(edge.x - pt.x) * scale), 2),
            };
          }).filter((item): item is NonNullable<typeof item> => item !== null);

          const imgData = ctx.createImageData(rw, rh);
          const data = imgData.data;

          // Tighter localized radius for accurate pilot route avoidance around intense cores
          const influencePx = Math.max(10, 15 * Math.pow(1.65, zoom - 6)) * scale * 2.4;
          const sigmaSq = influencePx * influencePx * 0.34;

          for (let py = 0; py < rh; py++) {
            for (let px = 0; px < rw; px++) {
              // Soft UK landmass & coastal shelf coverage mask
              let maskStrength = 0;
              for (let m = 0; m < projectedMasks.length; m++) {
                const mk = projectedMasks[m];
                const dx = px - mk.x;
                const dy = py - mk.y;
                const d2 = dx * dx + dy * dy;
                if (d2 < mk.rSq * 1.4) {
                  const falloff = Math.exp(-d2 / (mk.rSq * 0.68));
                  if (falloff > maskStrength) maskStrength = falloff;
                }
              }

              if (maskStrength < 0.08) continue;

              let weightedScoreSum = 0;
              let weightSum = 0;
              let maxKernel = 0;

              for (let i = 0; i < projectedSectors.length; i++) {
                const ps = projectedSectors[i];
                const dx = px - ps.x;
                const dy = py - ps.y;
                const d2 = dx * dx + dy * dy;
                if (d2 > sigmaSq * 5.5) continue;

                const w = Math.exp(-d2 / sigmaSq);
                if (w > maxKernel) maxKernel = w;
                const peakBias = w * (0.7 + 0.6 * (ps.score / 100));
                weightedScoreSum += ps.score * peakBias;
                weightSum += peakBias;
              }

              if (weightSum < 0.015 || maxKernel < 0.04) continue;

              const score = weightedScoreSum / weightSum;
              const { r, g, b } = scoreToRgb(score);
              const coreFalloff = Math.pow(Math.min(1, maxKernel * 1.35), 1.15);
              const densityOpacity = 0.28 + 0.54 * Math.min(1, score / 90);
              const alpha = Math.round(255 * Math.min(0.82, maskStrength * coreFalloff * densityOpacity));

              if (alpha > 4) {
                const idx = (py * rw + px) * 4;
                data[idx] = r;
                data[idx + 1] = g;
                data[idx + 2] = b;
                data[idx + 3] = alpha;
              }
            }
          }

          ctx.putImageData(imgData, 0, 0);
        }

        // Draw subtle TMA chokepoint radar range rings & selected sector reticle
        if (curRiskCells && curRiskCells.length > 0) {
          drawAirproxRiskCells(ctx, curRiskCells, (lat, lng) => {
            const pt = projection.fromLatLngToDivPixel(new google.maps.LatLng(lat, lng));
            return pt ? { x: (pt.x - left) * scale, y: (pt.y - top) * scale } : { x: -1e4, y: -1e4 };
          });
        }

        if (curShowChoke) {
          for (const ps of projectedSectors) {
            if (ps.sector.tmaPinchFactor >= 0.78 || ps.sector.id === curSelectedId) {
              const isSelected = ps.sector.id === curSelectedId;
              const ringRadius = Math.max(7, (isSelected ? 11 : 8) * Math.pow(1.22, zoom - 6));
              ctx.save();
              ctx.beginPath();
              ctx.arc(ps.x, ps.y, ringRadius, 0, Math.PI * 2);
              ctx.strokeStyle = isSelected ? 'rgba(6, 182, 212, 0.92)' : 'rgba(245, 158, 11, 0.55)';
              ctx.lineWidth = isSelected ? 1.5 : 1;
              ctx.setLineDash(isSelected ? [3, 2] : [2, 2]);
              ctx.stroke();
              ctx.restore();
            }
          }
        }

        // Draw UK AIP <= 5,000 ft airspace boundaries
        if (curShowAirspace && curAirspace.length > 0) {
          for (const vol of curAirspace) {
            if (!volumeIntersectsAltitudeBand(vol, curBand)) continue;
            const style = getLowerAirspaceStyle(vol.type, curLightMap);
            ctx.save();
            ctx.strokeStyle = style.stroke;
            ctx.fillStyle = style.fill;
            ctx.lineWidth = style.lineWidth * scale * 2;
            if (style.dashed) {
              ctx.setLineDash([3, 2]);
            }
            for (const ring of vol.rings) {
              if (ring.length < 3) continue;
              ctx.beginPath();
              let started = false;
              for (let i = 0; i < ring.length; i++) {
                const pt = projection.fromLatLngToDivPixel(new google.maps.LatLng(ring[i][0], ring[i][1]));
                if (!pt) continue;
                const px = (pt.x - left) * scale;
                const py = (pt.y - top) * scale;
                if (!started) {
                  ctx.moveTo(px, py);
                  started = true;
                } else {
                  ctx.lineTo(px, py);
                }
              }
              if (started) {
                ctx.closePath();
                ctx.fill();
                ctx.stroke();
              }
            }
            ctx.restore();
          }
        }
      }

      onRemove(): void {
        if (this.canvas.parentElement) {
          this.canvas.parentElement.removeChild(this.canvas);
        }
        canvasRef.current = null;
      }
    }

    const overlay = new CongestionRadarOverlay();
    overlay.setMap(map);
    overlayRef.current = overlay;

    const boundsListener = map.addListener('bounds_changed', () => {
      overlay.draw();
    });
    const idleListener = map.addListener('idle', () => {
      overlay.draw();
    });

    return () => {
      google.maps.event.removeListener(boundsListener);
      google.maps.event.removeListener(idleListener);
      overlay.setMap(null);
      overlayRef.current = null;
    };
  }, [map]);

  useEffect(() => {
    overlayRef.current?.draw();
  }, [sectors, sectorForecasts, selectedHourUtc, altitudeBand, showHeatmap, showChokepoints, showLowerAirspace, lowerAirspaceVolumes, selectedSectorId, airproxRiskCells, lightMap]);

  return null;
}
