# Standalone (no-server) build

Runs the whole of AeroDensity UK in the browser: the forecast model, events
calendar and ADS-B ingestion from `src/server/` are bundled into the page, and
`fetch('/api/...')` calls are answered in-browser by `api.ts`. Node built-ins are
swapped for small shims in `shims/` (bundled data files are served from memory;
`/tmp` caches go to localStorage).

- `npm run build:single` → `dist-standalone-single/index.html`, one ~6 MB file
  (~1 MB zipped) that opens by double-click and can be emailed.
- `npm run build:static` → `dist-standalone/`, the GitHub Pages site
  (deployed by `.github/workflows/pages.yml`).

Differences from the server version:
- Weather comes from Open-Meteo directly in the browser when online; offline it
  uses the calibrated weather baseline, so the forecast still renders.
- Briefings always use the local (non-Gemini) generator; no API key is shipped.
- Map uses the built-in UK vector radar canvas (no Google Maps key).
- "Download source zip" is not available.
- Custom events/NOTAMs are saved in the browser's localStorage.
- Live CAA RA(T) events are baked in at build time (`data/uk_live_events.json`); the
  Pages site is rebuilt daily to pick up new notices, and the offline file keeps the
  notices as of its build.
