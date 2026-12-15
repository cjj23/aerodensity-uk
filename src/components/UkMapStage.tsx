import { useCallback, useEffect, useState } from 'react';
import {
  APILoadingStatus,
  APIProvider,
  AdvancedMarker,
  ColorScheme,
  Map as GoogleMap,
  type MapCameraChangedEvent,
  type MapMouseEvent,
  useApiLoadingStatus,
  useMap,
} from '@vis.gl/react-google-maps';
import { LocateFixed, Minus, Plus } from 'lucide-react';
import type {
  AltitudeBandId,
  LowerAirspaceVolume,
  SectorHourForecast,
  UkSector,
} from '../shared/ukAirspace';
import { findNearestSector, formatLatLngAviation, scoreToHex } from '../utils/congestionColor';
import { UkCongestionCanvasOverlay } from './UkCongestionCanvasOverlay';
import { UkFallbackRadarMap } from './UkFallbackRadarMap';
import type { AirproxRiskCell } from '../utils/airproxRisk';

interface UkMapStageProps {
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
  focusTrigger: number;
  airproxRiskCells?: AirproxRiskCell[];
  lightMap?: boolean;
}

const UK_DEFAULT_CENTER = { lat: 53.75, lng: -2.45 };
const UK_DEFAULT_ZOOM = 6;

function RadarMapInner({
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
  focusTrigger,
  airproxRiskCells,
  lightMap = false,
}: UkMapStageProps) {
  const apiStatus = useApiLoadingStatus();
  const map = useMap();

  const [zoom, setZoom] = useState(UK_DEFAULT_ZOOM);
  const [cursorCoord, setCursorCoord] = useState<string>('53.750°N  002.450°W');
  const [mapsErrorReason, setMapsErrorReason] = useState<string | null>(null);

  useEffect(() => {
    if (apiStatus === APILoadingStatus.LOADED) return;
    const timer = setTimeout(() => {
      setMapsErrorReason('Maps API timed out — using Vector Radar');
    }, 6500);
    return () => clearTimeout(timer);
  }, [apiStatus]);

  useEffect(() => {
    const prevFailure = (window as unknown as { gm_authFailure?: () => void }).gm_authFailure;
    (window as unknown as { gm_authFailure?: () => void }).gm_authFailure = () => {
      setMapsErrorReason('Maps API key or referrer unauthorized');
    };

    const origError = console.error;
    console.error = (...args: unknown[]) => {
      origError.apply(console, args);
      const msg = args.map((a) => String(a)).join(' ');
      if (
        msg.includes('RefererNotAllowedMapError') ||
        msg.includes('ApiNotActivatedMapError') ||
        msg.includes('InvalidKeyMapError') ||
        msg.includes('ApiProjectMapError')
      ) {
        setMapsErrorReason('Google Maps unavailable for this host');
      }
    };

    return () => {
      (window as unknown as { gm_authFailure?: () => void }).gm_authFailure = prevFailure;
      console.error = origError;
    };
  }, []);

  useEffect(() => {
    if (!map || focusTrigger === 0) return;
    const target = sectors.find((s) => s.id === selectedSectorId);
    if (target) {
      map.panTo({ lat: target.lat, lng: target.lng });
      if ((map.getZoom() ?? 6) < 7) {
        map.setZoom(8);
      }
    }
  }, [focusTrigger, map, sectors, selectedSectorId]);

  const handleCameraChange = useCallback((ev: MapCameraChangedEvent) => {
    setZoom(ev.detail.zoom);
  }, []);

  const handleMapClick = useCallback(
    (ev: MapMouseEvent) => {
      const latLng = ev.detail.latLng;
      if (!latLng) return;
      const nearest = findNearestSector(latLng.lat, latLng.lng, sectors);
      if (nearest) {
        onSelectSector(nearest.id);
      }
    },
    [onSelectSector, sectors]
  );

  const handleMouseMove = useCallback((ev: MapMouseEvent) => {
    const latLng = ev.detail.latLng;
    if (latLng) {
      setCursorCoord(formatLatLngAviation(latLng.lat, latLng.lng));
    }
  }, []);

  const handleResetUk = useCallback(() => {
    if (map) {
      map.panTo(UK_DEFAULT_CENTER);
      map.setZoom(UK_DEFAULT_ZOOM);
    }
  }, [map]);

  const handleZoomDelta = useCallback(
    (delta: number) => {
      if (!map) return;
      const currentZoom = map.getZoom() ?? zoom;
      const next = Math.max(5, Math.min(12, Math.round(currentZoom + delta)));
      map.setZoom(next);
    },
    [map, zoom]
  );

  if (mapsErrorReason || apiStatus === APILoadingStatus.AUTH_FAILURE || apiStatus === APILoadingStatus.FAILED) {
    return (
      <UkFallbackRadarMap
        sectors={sectors}
        sectorForecasts={sectorForecasts}
        selectedHourUtc={selectedHourUtc}
        altitudeBand={altitudeBand}
        showHeatmap={showHeatmap}
        showAirfields={showAirfields}
        showChokepoints={showChokepoints}
        showLowerAirspace={showLowerAirspace}
        lowerAirspaceVolumes={lowerAirspaceVolumes}
        selectedSectorId={selectedSectorId}
        onSelectSector={onSelectSector}
        focusTrigger={focusTrigger}
        airproxRiskCells={airproxRiskCells}
        lightMap={lightMap}
        fallbackReason={mapsErrorReason ?? 'Vector Radar Canvas'}
      />
    );
  }

  return (
    <div className="absolute inset-0 bg-[#07090E]">
      {apiStatus !== APILoadingStatus.LOADED && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#07090E]/80 pointer-events-none">
          <div className="text-xs font-mono-tabular text-slate-300">Loading UK map tiles...</div>
        </div>
      )}
      <GoogleMap
        defaultCenter={UK_DEFAULT_CENTER}
        defaultZoom={UK_DEFAULT_ZOOM}
        minZoom={5}
        maxZoom={12}
        mapId="DEMO_MAP_ID"
        colorScheme={lightMap ? ColorScheme.LIGHT : ColorScheme.DARK}
        gestureHandling="greedy"
        disableDefaultUI
        onCameraChanged={handleCameraChange}
        onClick={handleMapClick}
        onMousemove={handleMouseMove}
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
      >
        <UkCongestionCanvasOverlay
          sectors={sectors}
          sectorForecasts={sectorForecasts}
          selectedHourUtc={selectedHourUtc}
          altitudeBand={altitudeBand}
          showHeatmap={showHeatmap}
          showChokepoints={showChokepoints}
          showLowerAirspace={showLowerAirspace}
          lowerAirspaceVolumes={lowerAirspaceVolumes}
          selectedSectorId={selectedSectorId}
          airproxRiskCells={airproxRiskCells}
          lightMap={lightMap}
        />

        {showAirfields &&
          sectors.map((sector) => {
            const entry = sectorForecasts[sector.id]?.[selectedHourUtc];
            const score = entry?.bands[altitudeBand]?.congestionScore ?? 0;
            const isSelected = sector.id === selectedSectorId;
            const color = scoreToHex(score);
            const showLabel = isSelected || zoom >= 8 || sector.tmaPinchFactor >= 0.88;

            return (
              <AdvancedMarker
                key={sector.id}
                position={{ lat: sector.lat, lng: sector.lng }}
                title={`${sector.icaoOrCode} · ${sector.name} (${score}/100)`}
                zIndex={isSelected ? 50 : Math.round(score)}
                onClick={() => onSelectSector(sector.id)}
              >
                <div className="flex flex-col items-center cursor-pointer group">
                  <div
                    className={`rounded-full transition-transform duration-150 ${
                      isSelected
                        ? 'w-4 h-4 ring-2 ring-cyan-300 ring-offset-2 ring-offset-[#07090E]'
                        : 'w-2.5 h-2.5 border border-slate-950 group-hover:scale-125'
                    }`}
                    style={{ backgroundColor: color }}
                  />
                  {showLabel && (
                    <span
                      className={`mt-1 px-1.5 py-0.5 text-[10px] font-mono-tabular leading-none rounded border whitespace-nowrap ${
                        isSelected
                          ? 'bg-[#07090E]/95 border-cyan-500 text-cyan-200'
                          : 'bg-[#07090E]/85 border-slate-800 text-slate-200'
                      }`}
                    >
                      {sector.icaoOrCode} · {score}
                    </span>
                  )}
                </div>
              </AdvancedMarker>
            );
          })}
      </GoogleMap>

      {/* Coordinate HUD */}
      <div className="absolute top-3 left-3 px-2.5 py-1.5 bg-[#0E131D]/90 border border-slate-800 rounded text-xs text-slate-300 font-mono-tabular pointer-events-none">
        {cursorCoord}
      </div>

      {/* Aviation Map Controls */}
      <div className="absolute top-3 right-3 flex flex-col bg-[#0E131D]/95 border border-slate-800 rounded overflow-hidden">
        <button
          type="button"
          onClick={() => handleZoomDelta(1)}
          className="p-2 text-slate-300 hover:text-white hover:bg-slate-800/80 transition-colors border-b border-slate-800"
          title="Zoom in"
          aria-label="Zoom in"
        >
          <Plus className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => handleZoomDelta(-1)}
          className="p-2 text-slate-300 hover:text-white hover:bg-slate-800/80 transition-colors border-b border-slate-800"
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
  );
}

export function UkMapStage(props: UkMapStageProps) {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;

  if (!apiKey) {
    return (
      <UkFallbackRadarMap
        sectors={props.sectors}
        sectorForecasts={props.sectorForecasts}
        selectedHourUtc={props.selectedHourUtc}
        altitudeBand={props.altitudeBand}
        showHeatmap={props.showHeatmap}
        showAirfields={props.showAirfields}
        showChokepoints={props.showChokepoints}
        showLowerAirspace={props.showLowerAirspace}
        lowerAirspaceVolumes={props.lowerAirspaceVolumes}
        selectedSectorId={props.selectedSectorId}
        onSelectSector={props.onSelectSector}
        focusTrigger={props.focusTrigger}
        airproxRiskCells={props.airproxRiskCells}
        lightMap={props.lightMap}
        fallbackReason="Vector Radar Canvas"
      />
    );
  }

  return (
    <APIProvider apiKey={apiKey} libraries={['marker']} language="en" region="GB">
      <RadarMapInner {...props} />
    </APIProvider>
  );
}
