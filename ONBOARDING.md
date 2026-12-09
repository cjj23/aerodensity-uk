# AeroDensity UK — Beginner Onboarding Pack

Welcome to **AeroDensity UK**! This guide gets you from zero to running the app locally, understanding the aviation concepts behind it, and making your first change in under 10 minutes.

---

## 1. What Does AeroDensity UK Do?

AeroDensity UK forecasts **tomorrow's low-altitude air traffic congestion (below 5,000 ft)** across **32 UK General Aviation (GA) airfields, gliding ridges, and airspace chokepoints**.

Instead of only showing weather, it combines:
- **5 years of UK weather history + tomorrow's hourly forecast** (via Open-Meteo, with an automatic offline fallback), and
- **A server-side Ridge Regression model** (`< 2026` training data vs. `2026` validation holdout)

to predict hour-by-hour (`00:00–23:00 UTC`) traffic density across four altitude bands.

### Key Terms at a Glance
| Term | What It Means |
| :--- | :--- |
| **Congestion Score (`0–100`)** | `0–27` **Low** · `28–51` **Moderate** · `52–75` **High** · `76–100` **Severe** |
| **90% CI Aircraft Count** | Projected aircraft within `25 nm` plus a 5th–95th percentile uncertainty range (e.g. `16 ac (12–21)`) |
| **Altitude Bands** | `All < 5,000 ft`, `SFC–1,500 ft` (circuits), `1,500–3,000 ft` (TMA transit), `3,000–5,000 ft` (cross-country & gliding) |
| **Flight Categories** | **VMC** (good visual flying), **MVFR** (marginal), **IMC** (below VFR minima) |

> **Note:** This tool is for pre-flight situational awareness and research only—not operational navigation or ATC separation.

---

## 2. Quickstart: Run Locally in 5 Minutes

### Prerequisites
- **Node.js** (v20+ recommended) and **npm**

### Step 1: Install dependencies
```bash
npm install
```

### Step 2: Optional environment variables
The app runs out of the box with zero API keys (it includes a built-in UK Vector Radar map and offline weather fallback). If you want live Google Maps dark tiles or Gemini features, copy `.env.example`:
```bash
cp .env.example .env
```
- `VITE_GOOGLE_MAPS_API_KEY` *(optional)*: Enables Google Maps dark tiles.
- `GEMINI_API_KEY` *(optional)*: Reserved for AI pre-flight briefings.

### Step 3: Start the dev server
```bash
npm run dev
```
Open **`http://localhost:8080`** in your browser.
*(On startup, the server warms up the 5-year weather cache and trains the baseline model in the background—this takes a few seconds on the first load.)*

### Step 4: Verify your setup
```bash
npm run lint    # TypeScript type-check (tsc --noEmit)
npm run build   # Production client (dist/) + server (server.js) build
```

---

## 3. Guided Tour of the App (4 Tabs)

1. **Forecast Map** — Interactive UK map showing `0–100` congestion contours, airfields, and chokepoints.
   - **Left panel:** Switch altitude bands, toggle map layers, and inspect the selected sector's weather & 5-year analog comparison.
   - **Bottom tray:** Scrub or play through all 24 hours (`00:00–23:00 UTC`) of tomorrow's forecast.
2. **Corridor Breakdown** — Searchable, sortable table of all 32 UK sectors with flight categories, cloud base, wind/gusts, and congestion drivers.
3. **Route Planner** — Pick a **Departure → Destination** (e.g. `EGBP` Kemble → `EGSU` Duxford) and departure hour to score along-track chokepoint exposure and get `±2h` time-shift or altitude-band deconfliction suggestions.
4. **5-Year Model** — Inspect pre-2026 vs. `2026` validation metrics (`R²`, Daytime MAE/RMSE, Hotspot Recall/Precision, Climatology Skill), tune hyperparameters, retrain live, or upload a custom CSV/JSON ADS-B dataset.

---

## 4. How the Codebase Is Organized

```text
aerodensity-uk/
├── server.ts                              # Express API + Vite dev middleware (port 8080)
├── src/
│   ├── App.tsx                            # Top bar, tab switching & shared forecast state
│   ├── shared/
│   │   ├── ukAirspace.ts                  # The 32 UK sectors, altitude bands & TypeScript types
│   │   └── routePlanner.ts                # A-to-B corridor geometry & ±2h deconfliction logic
│   ├── server/
│   │   ├── weatherService.ts              # Open-Meteo 5-year archive & next-day forecast + fallback
│   │   ├── forecastModel.ts               # Feature engineering, Ridge regression & 90% CI bands
│   │   └── adsbIngestion.ts               # Custom CSV/JSON ADS-B dataset parser & validator
│   ├── components/
│   │   ├── UkMapStage.tsx                 # Google Maps / Vector Radar switcher
│   │   ├── LeftBriefingPanel.tsx          # Sector details, layer toggles & historical analogs
│   │   ├── BottomTrajectoryTray.tsx       # 24h UTC timeline scrubber
│   │   ├── CorridorBreakdownView.tsx      # 32-sector sortable table
│   │   ├── RoutePlannerView.tsx           # A-to-B VFR route & deconfliction UI
│   │   └── ModelTrainingView.tsx          # Validation metrics, retraining & ADS-B upload UI
│   └── utils/
│       └── congestionColor.ts             # Score-to-color ramp, haversine distance & formatting
├── Dockerfile                             # Cloud Run production container
└── IMPROVEMENTS.md                        # Team roadmap & completed milestones
```

---

## 5. Backend API Cheat Sheet

| Method & Path | Purpose |
| :--- | :--- |
| `GET /api/health` | Server health check |
| `GET /api/forecast` | Returns tomorrow's 24h forecast for all 32 sectors + model metrics |
| `POST /api/model/train` | Retrains the Ridge model with custom `trainingYears`, `ridgeAlpha`, etc. |
| `GET /api/adsb/sample.csv` | Downloads a sample UK ADS-B CSV you can edit and re-upload |
| `POST /api/adsb/upload` | Ingests a custom CSV/JSON ADS-B dataset and retrains |
| `DELETE /api/adsb/dataset` | Resets back to the built-in simulated ADS-B baseline |

---

## 6. Picking Up Your First Task

1. Check open GitHub issues (`gh issue list`) and [IMPROVEMENTS.md](./IMPROVEMENTS.md) to see what's next.
2. Create a branch, make your changes, and run `npm run lint && npm run build` before committing.
3. Add a one-line summary to the **Team Change Log** in [README.md](./README.md) when your change lands.

---

## 7. Frequently Asked Questions (FAQ)

**Do I need a Google Maps or Gemini API key to run the app?**  
No. If `VITE_GOOGLE_MAPS_API_KEY` is omitted, the app automatically falls back to its built-in UK Vector Radar map. Weather data also has an offline calibrated fallback if Open-Meteo is unreachable.

**Why does the first page load take a few seconds?**  
On startup, `server.ts` warms up the 5-year UK weather cache and trains the Ridge Regression baseline model in the background. Subsequent requests are fast.

**What does the `0–100` Congestion Score mean?**  
`0–27` is **Low**, `28–51` is **Moderate**, `52–75` is **High**, and `76–100` is **Severe** traffic density within `25 nm` of a sector.

**Why are aircraft counts shown as a range like `16 ac (12–21)`?**  
The range is a **90% confidence interval** (5th–95th percentile) computed from residual quantiles on the `2026` validation holdout set, showing forecast uncertainty alongside the point estimate.

**Can I use this for real flight navigation or ATC separation?**  
No. AeroDensity UK is for pre-flight situational awareness, route planning research, and historical trend modeling only. Always use official NOTAMs, Met Office briefings, and ATC clearances for flight decisions.

**How do I test with real ADS-B traffic data instead of simulated data?**  
Open the **5-Year Model** tab, download the sample CSV (`/api/adsb/sample.csv`), replace it with your own UK ADS-B / OpenSky / CAA movement CSV or JSON, and upload it. You can reset to the built-in baseline anytime.

**How does the Route Planner pick sectors along my A-to-B track?**  
It projects all 32 UK sectors onto the track between your Departure and Destination, includes sectors within your chosen corridor width (default `±20 nm`), evaluates each at your estimated passage hour (UTC), and checks `±2h` departure shifts and altitude bands to avoid High/Severe peaks.

**Which port does the app run on?**  
`http://localhost:8080` by default (`PORT` env var in `server.ts`, matching Google Cloud Run).
