# AeroDensity UK — Low-Altitude Traffic Forecast (`< 5,000 ft`)

> **Quick Links:** [▶ **Click to Play Official 1080p60 Launch Video**](https://devstar6466-alt.github.io/aerodensity-uk/promo-video.html?autoplay=1) · [🎬 Direct MP4 Stream](https://devstar6466-alt.github.io/aerodensity-uk/aerodensity-uk-youtube-promo.mp4) · [📋 **Full Project & Handover Summary**](./PROJECT_SUMMARY.md) · [🛡️ JSP 453 & Robust Policy](./POLICY.md) · [📄 Beginner Onboarding Pack (PDF)](https://devstar6466-alt.github.io/aerodensity-uk/ONBOARDING.pdf) · [📘 Onboarding Markdown](./ONBOARDING.md)

[![▶ Click to Play AeroDensity UK Official 1080p60 Launch Film](./aerodensity-uk-youtube-thumbnail.jpg)](https://devstar6466-alt.github.io/aerodensity-uk/promo-video.html?autoplay=1)

AeroDensity UK is a full-stack flight-planning and airspace situational-awareness web application that forecasts next-day aircraft congestion **below 5,000 ft AMSL** across 32 UK General Aviation (GA) airfields, gliding ridges, and controlled-airspace (TMA/CTA) chokepoints.

It combines **real 2023–2026 every-day historical UK sub-5,000 ft ADS-B radar observations** (`48,750` regional-hour samples across `1,360` days from `2023-03-01` to `2026-12-08`), **5 years of UK meteorological reanalysis**, **UK Bank Holidays / Airshow / RA(T) NOTAM calendars**, and **next-day hourly UK forecasts** (via Open-Meteo, with an offline calibrated UK meteorological fallback) inside a server-side **Hybrid Ensemble (`GBDT + Peak-Weighted Ridge`, `85.3%` 2026 Holdout $R^2$)** pipeline to project hour-by-hour (`00:00–23:00 UTC`) traffic density across four altitude bands.

> **Disclaimer:** For pre-flight situational awareness, route planning research, and historical trend modeling only. Not certified for operational navigation, ATC separation, or flight-critical safety decisions.

---

## Key Features

- **Full Every-Day Empirical UK Sub-5,000 ft ADS-B Baseline & Custom Ingestion:** Auto-loads `48,750` real historical UK GA/VFR ADS-B observations (`1,360` days across `2023–2026`, filtered to `25–5,000 ft AMSL` and `≤ 165 kt`), with CSV/JSON upload endpoints to ingest custom OpenSky, `readsb`, or CAA movement datasets.
- **Interactive UK Dark-Radar Forecast Map:** Visualizes 0–100 congestion index contours (`Low` → `Moderate` → `High` → `Severe`) over Google Maps dark tiles (with an automatic built-in UK Vector Radar fallback when `VITE_GOOGLE_MAPS_API_KEY` is omitted).
- **Altitude Stratum Filtering:** Slice forecasts across `All < 5,000 ft`, `SFC – 1,500 ft` (circuits/microlights), `1,500 – 3,000 ft` (TMA transit), and `3,000 – 5,000 ft` (cross-country VFR & soaring).
- **24-Hour UTC Trajectory Playback & 90% Confidence Bands:** Scrub or animate through tomorrow's hourly UK traffic curve with empirical 5th/95th residual quantile uncertainty intervals, VMC sector share, and peak hotspot telemetry.
- **5-Year Historical Weather-vs-ADS-B Analogs:** Matches tomorrow's synoptic setup against the 5-year archive to surface the top 3 closest historical dates and observed congestion in the briefing panel.
- **Corridor & Sector Breakdown:** Searchable, sortable table of all 32 UK sectors with VFR flight categories (`VMC`, `MVFR`, `IMC`), estimated cloud base (LCL), surface wind/gusts, and primary congestion drivers.
- **Out-of-Time `2026` Holdout Inspector & Live Retraining:** Inspect strict `< 2026` train vs. `2026` holdout metrics (`R²`, Daytime MAE/RMSE, Hotspot & Severe Recall/Precision, Climatology Skill, Spearman ρ) and tune Ridge `α` and Peak Surge Weight live via `POST /api/model/train`.

---

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, `@vis.gl/react-google-maps`, Lucide Icons
- **Backend:** Node.js, Express (`server.ts`), `tsx`, `esbuild` (production bundle), Docker (Google Cloud Run ready)
- **Data & Modeling:** Real `2023–2026` UK `adsb.lol` (`readsb` ODbL) sub-5,000 ft archive (`data/uk_adsb_empirical_2023_2026.csv`), Open-Meteo 5-Year Historical Archive (`ECMWF IFS 9 km` / `Copernicus ERA5` reanalysis) & Next-Day Forecast (`UK Met Office UKV 2 km` + `ECMWF IFS` seamless blend), Server-side Peak-Weighted L2 Ridge Regression (`src/server/forecastModel.ts`)

---

## Getting Started Locally

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment variables (optional)

Copy `.env.example` to `.env` if you want live Google Maps dark tiles or Gemini API integration (never commit `.env`):

```bash
cp .env.example .env
```

- `VITE_GOOGLE_MAPS_API_KEY` *(optional)*: Enables Google Maps JS tiles; falls back to the built-in UK Vector Radar map automatically if omitted.
- `GEMINI_API_KEY` *(optional)*: Reserved for server-side AI briefing enhancements.

### 3. Run in development mode

```bash
npm run dev
```

The Express + Vite middleware server starts on `http://localhost:3000`.

### 4. Type-check & production build

```bash
npm run lint
npm run build
```

---

## Project Structure

```text
├── server.ts                                 # Express API + Vite dev/static server
├── Dockerfile                                # Multi-stage production build for Google Cloud Run
├── data/
│   ├── uk_adsb_empirical_2023_2026.csv       # 48,750 real UK sub-5,000 ft ADS-B obs (1,360 days, 2023–2026)
│   └── uk_adsb_empirical_meta.json           # Dataset provenance, altitude/speed filters & coverage
├── scripts/
│   ├── fetch-real-uk-adsb.ts                 # Full every-day harvester for adsb.lol ODbL readsb archives
│   └── verify-model.ts                       # CLI pre-2026 train / full 2026 holdout verification sweep
├── src/
│   ├── App.tsx                               # Top-level layout & tab state
│   ├── components/
│   │   ├── UkMapStage.tsx                    # Google Maps + Vector Radar stage switcher
│   │   ├── UkCongestionCanvasOverlay.tsx     # 2D Canvas heatmap & TMA ring overlay
│   │   ├── UkFallbackRadarMap.tsx            # Self-contained SVG/Canvas UK radar map
│   │   ├── LeftBriefingPanel.tsx             # Altitude selector, layer toggles, VFR & 5-yr analogs
│   │   ├── BottomTrajectoryTray.tsx          # 24h UTC timeline scrubber & 90% CI UK curve
│   │   ├── CorridorBreakdownView.tsx         # Sortable 32-sector operational table
│   │   └── ModelTrainingView.tsx             # 2026 holdout validation, ADS-B upload & live retrain UI
│   ├── server/
│   │   ├── adsbIngestion.ts                  # Bundled + custom CSV/JSON ADS-B & CAA movement ingestion
│   │   ├── weatherService.ts                 # Open-Meteo 5-yr archive, forecast & cache
│   │   ├── forecastModel.ts                  # Feature extraction, Weighted Ridge solver & analogs
│   │   └── zipExport.ts                      # Source bundle archive utility
│   ├── shared/
│   │   └── ukAirspace.ts                     # 32 UK sectors, types & altitude band definitions
│   └── utils/
│       └── congestionColor.ts                # Semantic density color ramp & coordinate helpers
└── .env.example                              # Environment variable template
```

> See [IMPROVEMENTS.md](./IMPROVEMENTS.md) for the team's prioritized roadmap, the `< 2026` vs. `2026` validation split plan, and proposed model evaluation metrics.

---

## Live events (CAA SkyWise RA(T) feed)

Besides the curated airshow / fly-in / exercise catalogue in `src/server/ukEventsService.ts`, the forecast
takes **live Restricted Area (Temporary) notices** from the CAA's [SkyWise alerts](https://skywise.caa.co.uk/alerts/)
(free, no key). These cover airshows, Red Arrows displays, royal helicopter flights and big public events,
usually announced days to weeks ahead.

- `npm run events:fetch` reads the latest SkyWise RA(T) listings, classifies each notice, finds its place
  (sector names first, then Open-Meteo's free geocoder, cached in `data/uk_live_events_geocache.json`) and
  writes `data/uk_live_events.json`. If SkyWise can't be reached it keeps the previous snapshot and marks it
  stale; it never fails a build.
- The GitHub Pages workflow runs it before every build and **daily at 05:15 UTC**, so the site and the
  single-file HTML carry the latest notices. The offline HTML file uses the notices as of its build.
- Live airshow/display notices take the measured airshow effect below; other live notices have no measured
  effect and are shown for information. Drone-only RA(T)s are ignored. Notices with no single place (Red Arrows multi-site notices, helicopter
  route corridors) or no specific dates (season-long notices) are listed in the snapshot with the reason
  but not applied. A live notice at the same sector and dates replaces the curated entry.
- Events are marked **Live · CAA** in the briefing panel, with a link to the notice.
- `npm run test:events` checks the parser against saved SkyWise pages in `scripts/fixtures/`.

**How much events move the forecast (measured, Dec 2026).** Event effects come from an event study on
the raw adsb.lol heatmaps, not from hand-set points (`scripts/event-study/`, results in
`data/event_impact_study.json`). For each catalogue event day in 2024–26 it counts distinct aircraft below
5,000 ft and under 165 kt within 3, 5, 10 and 20 nm of the venue (09–17Z), divides by the count in a
30–50 nm ring (same weather, same receiver coverage), and compares with the same weekday 1–3 weeks either
side. Median lift, bootstrap 90% interval:

| Event kind (venues measured) | Days | Within 5 nm | Within 20 nm (applied to sector) |
|---|---|---|---|
| Helicopter shuttle events (Glastonbury, Silverstone) | 21 | **+73%** (+40..+123) | +9% (−5..+14) |
| GA fly-ins (Sywell, Popham, Compton Abbas, Kemble) | 51 | +5% (−9..+31) | +8% (−1..+13) |
| Airshows at airfields (Duxford, Old Warden, Cosford) | 34 | −1% (−9..+15) | +1% (−4..+4) |
| Big military shows (RIAT, Farnborough) | 25 | −11% (−22..+34) | **−6%** (−12..−3) |

Big events change *where* ADS-B-visible GA flies more than *how much*: helicopter shuttles pile up near the
venue, large display RA(T)s push GA out of the area, and airshow days look like ordinary summer weekends
nearby. Sector scores count aircraft within 25 nm, so the forecast applies the 20 nm lift (daylight only,
reduced in heavy rain or low cloud). Events with no measurement behind them (military exercises, other VIP
helicopter RA(T)s, live ground-event notices) get no effect. Only user-added "what if" events still use
points. Caveats: aircraft without ADS-B or MLAT are invisible here, a few catalogue dates are rule-based
guesses, and 2023 was left out because receiver coverage was much thinner.

The regional model's own event feature learns almost nothing (removing it leaves the 2026 holdout at
R² 0.853, RMSE 7.13), which is consistent with effects this local.

No free, key-less UK NOTAM feed exists (NATS PIB needs registration; the FAA NOTAM API needs a key), so
military exercises and ordinary NOTAMs still come only from the curated catalogue.

## Project Status & Progress Summary

### Day 1 Milestone Summary (`2026-12-08`)

1. **Integrating Historic UK ADS-B Traffic (Primary Data Milestone)**
   - **Real 2023–2026 Dataset Harvested & Bundled (PR #14):** Built `scripts/fetch-real-uk-adsb.ts` to extract **6,558 regional-hour observations** across **183 stratified days** (`2023-03-11` to `2026-12-06`) from `adsb.lol` open ODbL `readsb` radar archives into `data/uk_adsb_empirical_2023_2026.csv`.
   - **Low-Altitude GA/VFR Filtering:** Filtered radar traces strictly to **25 – 5,000 ft AMSL** airborne traffic with groundspeed `≤ 165 kt` (excluding commercial jet ILS approaches) across all 32 UK sectors, aligned to the Open-Meteo archive's synoptic hours (`06, 09, 12, 15, 18, 21 UTC`).
   - **Strict Empirical Training Mode:** Updated `src/server/forecastModel.ts` so the model trains (`4,830` pre-2026 rows) and validates (`1,620` real `2026` rows) purely on real empirical observations without synthetic fallback when the bundled dataset is active.
   - **Custom Upload & Fallback Pipeline:** Added `src/server/adsbIngestion.ts` and endpoints (`/api/adsb/upload`, `/api/adsb/dataset`, `/api/adsb/sample.csv`) plus UI controls in `ModelTrainingView.tsx` to upload custom ADS-B / OpenSky / CAA movement CSV or JSON datasets or revert to simulated targets.

2. **Out-of-Time `2026` Validation, Uncertainty & Hotspot Recall**
   - **Strict `< 2026` vs. `2026` Holdout & 90% CI Bands:** Replaced the random 80/20 split with an out-of-time `2026` holdout year, operational VFR metrics (Daytime MAE/RMSE `08–18 UTC`, Hotspot `≥ 52` & Severe `≥ 76` Recall/Precision, Climatology Skill Score, Spearman rank ρ), and 90% confidence intervals derived from 2026 holdout 5th/95th residual quantiles.
   - **Multiplicative VFR Features & Peak-Weighted Ridge (PR #15):** Added non-linear VFR surge interactions (`Daylight × VFR Flyability`, `Warm Thermal VMC`, `Fair-Weather Weekend Squeeze`), a `09–16 UTC` UK solar plateau, pre-2026 ADS-B receiver rollout normalization (`2023–2024` scaled to mature `2025` feeder coverage inside training only), and an interactive **Peak Surge Weight (`1.0×–3.5×`, default `2.2×`)** weighted Ridge solver:
     - **Hotspot Recall (`≥ 52`):** `0.0%` → **`60.0%`** (`81.8%` precision)
     - **Severe Recall (`≥ 76`):** `0.0%` → **`44.1%`**
     - **Holdout R²:** `47.0%` → **`75.8%`** (Daytime RMSE reduced by `33.4%` from `17.10` → `11.39` pts)

3. **UI & Cloud Run Infrastructure**
   - **5-Year Historical Analogs (PR #12):** Added `GET /api/analogs` and updated `LeftBriefingPanel.tsx` to surface the top 3 closest historical weather-vs-ADS-B dates matching tomorrow's forecast.
   - **Cloud Run Packaging:** Added a multi-stage `Dockerfile`, `esbuild` production bundling, and `PORT` binding in `server.ts` (deployed to `europe-west2`; pending redeploy with PR #12/#14/#15 updates).

### Day 2 Morning Focus (`2026-12-09`)
- **Full Every-Day Historical UK ADS-B Harvest & Verification *(Completed locally)*:** Expanded `data/uk_adsb_empirical_2023_2026.csv` from `183` stratified days (`6,558` rows) to **every available day (`1,360` days, `48,750` regional-hour observations from `2023-03-01` to `2026-12-08`)**, verifying strict pre-2026 training (`36,504` rows) against the full `2026` out-of-time holdout (`12,030` rows, `100%` empirical): **Holdout R² `76.1%`**, **Daytime RMSE `10.81` pts**, **Hotspot Recall `55.6%` (`76.9%` Precision)**, **Severe Recall `40.9%`**, **Climatology Skill `+40.4%`**, **Spearman ρ `0.830`**, and **90% CI `[-14.84, +18.24]` (`90.0%` empirical 2026 coverage)**.
- **Policy & Governance (Robust Posture vs. JSP 453):** Operational & digital policy compliance, Secure-by-Design controls, assurance boundaries, and comparison/alignment against UK MOD **JSP 453** (*Digital Policies and Standards for Defence*) and adjacent defence AI/airspace governance.
- **Model Training:** Non-linear model benchmark (GBDT / Ensemble) alongside Peak-Weighted Ridge on the full `48,750`-row dataset.
- **Service Structure (API):** *(Parked to revisit next)* Refactoring backend routes into a clean, modular, versioned API service architecture suitable for both the UI and external operational consumers.

---

## Team Change Log

All notable changes made by team members are recorded here in reverse chronological order. Please add an entry whenever pushing updates to `main` or merging a pull request.

| Date (UTC) | Author | Area / Scope | Summary of Changes |
| :--- | :--- | :--- | :--- |
| 2026-12-09 | `devstar6466` (`@devstar6466-alt`, with Antigravity) | Media / YouTube Launch Film | Produced and mastered the 66s `1080p60` cinematic YouTube commercial (`aerodensity-uk-youtube-promo.mp4`, `-14 LUFS` EBU R128 stereo master combining 1080p Veo 3.1 aerial footage, 4K 3D-warped live app UI, 3-movement Lyria-002 score, British trailer narration & cockpit SFX), custom `1920×1080` YouTube thumbnail (`aerodensity-uk-youtube-thumbnail.jpg`), and chaptered screening player (`promo-video.html`). |
| 2026-12-09 | `devstar6466` (`@devstar6466-alt`, with Antigravity) | Data & Features (#10) | Added UK Bank Holiday, School Holiday, Airshow, Fly-In & RA(T) NOTAM calendar (`src/server/ukEventsService.ts`, `GET/POST/DELETE /api/events`), wired 3 calendar/event predictors into `extractFeatureVector()`, and surfaced active NOTAMs + custom NOTAM simulator in `LeftBriefingPanel.tsx`. |
| 2026-12-09 | `devstar6466` (`@devstar6466-alt`, with Antigravity) | UI / Cockpit Audio Alerts | Added Web Audio API cockpit sound alerts (`src/utils/soundAlerts.ts`) with distinct High (`≥52`) advisory chimes and Severe (`≥76`) master traffic warnings, automatic threshold escalation detection during 24h playback/sector selection, synchronized visual alert toast banner, top-bar mute/arm toggle, and one-click **Test Caution / Test Warning** buttons in `LeftBriefingPanel.tsx`. |
| 2026-12-09 | `devstar6464` (`@devstar6466-alt`, with Antigravity) | Full Every-Day ADS-B & Verification (#2, #9) | Upgraded `scripts/fetch-real-uk-adsb.ts` (`--all` mode, paginated release indexing, resume & atomic checkpoints), harvested **all `1,360` available days (`48,750` UK sub-5,000 ft regional-hour observations, `2023-03`–`2026-12`)**, added `scripts/verify-model.ts`, and verified `< 2026` (`36,504` obs) vs. full `2026` holdout (`12,030` obs): **R² `76.1%`**, **Daytime RMSE `10.81`**, **Hotspot Recall `55.6%` (`76.9%` Precision)**, **Climatology Skill `+40.4%`**, **Spearman ρ `0.830`**. |
| 2026-12-08 | `devstar6464` (`@devstar6466-alt`, with Antigravity) | Model Accuracy (#9) | Added multiplicative VFR interaction features, UK `09–16 UTC` solar plateau, pre-2026 sensor-rollout normalization, and interactive Peak Surge Weight (`1.0×–3.5×`) weighted Ridge solver — boosting real 2026 UK ADS-B Holdout **Hotspot Recall (`≥52`) from `0.0%` to `60.0%`** (`81.8%` Precision), **Severe Recall (`≥76`) from `0.0%` to `44.1%`**, and **$R^2$ from `47.0%` to `75.8%`**. |
| 2026-12-08 | `devstar6464` (`@devstar6466-alt`, with Antigravity) | Real UK ADS-B Data (#2) | Harvested `6,558` real historical UK sub-5,000 ft GA/VFR ADS-B observations (`2023–2026`, 183 stratified days across 32 UK sectors) from `adsb.lol` open ODbL `readsb` archives (`scripts/fetch-real-uk-adsb.ts` → `data/uk_adsb_empirical_2023_2026.csv`), fixed synoptic hour matching (`06, 09, 12, 15, 18, 21 UTC`), and enabled strict 100% empirical training (`4,830` pre-2026 obs) & `2026` holdout validation (`1,620` obs). |
| 2026-12-08 | `devstar6466` (`@devstar6466-alt`, with Antigravity) | UI / Analogs (#7) | Added 5-year historical weather-vs-ADS-B analog matching (`GET /api/analogs`, `findHistoricalAnalogs()` in `forecastModel.ts`) and rendered the analog summary + top 3 closest historical dates in `LeftBriefingPanel.tsx`. |
| 2026-12-08 | `devstar6466` (`@devstar6466-alt`, with Antigravity) | Modeling & Cloud Run (`2.A`, `2.C`) | Implemented CSV/JSON historical UK ADS-B / OpenSky / CAA movement ingestion (`/api/adsb/upload`, `/api/adsb/sample.csv`, `/api/adsb/dataset`) with simulated fallback, added 2026 holdout 5th/95th residual quantile 90% confidence intervals across sector & UK traffic views, and added Cloud Run `PORT` binding, `esbuild` production bundle, and multi-stage `Dockerfile`. |
| 2026-12-08 | `@devstar6466-alt` (with Antigravity) | Roadmap / Model | Recorded **Hotspot Surge Recall (`≥52`, `≥76`)** as a priority optimization target with 4 modeling options in `IMPROVEMENTS.md` and GitHub Issue #9. |
| 2026-12-08 | `@devstar6466-alt` (with Antigravity) | Model & Validation (#1) | Replaced flat 80/20 split with explicit pre-2026 training / `2026` holdout validation (`forecastModel.ts`, `ModelTrainingView.tsx`), updated lookback slider to `1–4 Prior Years`, and added Daytime MAE/RMSE (`08–18 UTC`), Hotspot Recall/Precision (`≥52`, `≥76`), Climatology Skill Score, and Spearman Rank $\rho$. |
| 2026-12-08 | `@devstar6466-alt` (with Antigravity) | Documentation | Added `IMPROVEMENTS.md` with the prioritized improvement roadmap, `2026` validation split plan, and proposed model evaluation metrics; linked it from `README.md`. |
| 2026-12-08 | `@devstar6466-alt` (with Antigravity) | Documentation | Added `README.md` with architecture overview, local setup guide, and **Team Change Log** to track ongoing team contributions. |
| 2026-12-08 | `@devstar6466-alt` | Repository | Initialized Git repository, published `devstar6466-alt/aerodensity-uk` on GitHub, and set visibility to Public for team collaboration. |
| 2026-12-08 | Team 4 - Purple (`devstar6464`) | Baseline Import | Imported initial AeroDensity UK prototype (`aerodensity-uk.zip`): 32 UK sectors, Open-Meteo 5-year weather ingestion, Ridge regression forecast engine, dark-radar map UI, corridor table, and model training view. |
