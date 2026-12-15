# AeroDensity UK — Complete Project & Engineering Handover Summary

**Team:** Table 4 Green  
**Repository:** https://github.com/devstar6466-alt/aerodensity-uk  
**Stack:** React 19 · TypeScript · Vite · Express (Node 22) · Pure-TS ML (`GBDT + Ridge` Hybrid Ensemble) · Gemini 2.5 Flash (`@google/genai`) · Google Cloud Run (`europe-west2` London)

This document is a complete, permanent record of the architecture, data engineering, machine learning iterations, design decisions, governance policies, Q&A explanations, pitch script, and future roadmap developed across the **AeroDensity UK** hackathon build.

---

## 1. Mission & Operational Problem

### The UK Low-Level (`< 5,000 ft`) Blind Spot
1. **Military CADS Silo:** UK military low-level VFR crews (RAF fast-jets, Army Air Corps rotary, Royal Navy, training squadrons) log planned routes in the **Centralised Aviation Data Service (CADS)** — so military planners can deconflict against *other military aircraft*.
2. **Unfiled Civilian VFR Blind Spot:** Over 10,000 civilian General Aviation (GA) light aircraft, microlights, helicopters, and gliders operate in uncontrolled **Class G** airspace below `5,000 ft AMSL` without filing flight plans or accessing CADS. They are **invisible to military CADS planners**, and civilian pilots cannot see CADS.
3. **Reactive vs. Predictive Gap:** Live ADS-B apps only display *where aircraft are right now* — offering zero visibility into **tomorrow's** hour-by-hour choke-point surges (e.g., a sunny bank-holiday Saturday compressing VFR traffic beneath `2,500 ft` London/Manchester TMA shelves such as the Bovingdon Gap or Salisbury Plain edges).

### The AeroDensity UK Solution
A cloud-hosted (`Google Cloud Run`, `europe-west2`) **24-hour predictive low-altitude congestion & pre-flight deconfliction platform** covering **32 UK sectors & TMA chokepoints** across **4 vertical altitude strata** (`All < 5,000 ft`, `SFC–1,500 ft`, `1,500–3,000 ft`, `3,000–5,000 ft`):
- **Dual-Use by Design:** Serves **MOD CADS / DAATM** planners via a read-only REST JSON feed (`GET /api/forecast`) with zero OPSEC leakage of military routes, while serving **civilian UK GA pilots & clubs** via an open dark-cockpit web portal.
- **100% Open / OFFICIAL Data & Zero PII:** Strip all individual aircraft identifiers (hex codes, tail numbers, owner records) and store only anonymised regional hourly traffic counts (`ac/25nm` and `0–100` Congestion Index).

---

## 2. Chronological Engineering & "Fail Fast" Journey

### Phase 1 — Harvesting 4 Years of Real UK Sub-5,000 ft ADS-B Data (`scripts/fetch-real-uk-adsb.ts`)
- **Initial Prototype → Empirical Upgrade:** Replaced synthetic target generation with real historical `readsb` 10-second radar heatmaps from the open-licensed (`ODbL`) **`adsb.lol` `globe_history`** archive (`2023–2026`).
- **Full Archive Harvest (`--all` mode):** Upgraded the harvester with paginated GitHub release indexing across both `adsb.lol` yearly archives, atomic checkpoint/resume support, and automated metadata generation:
  - **Coverage:** **`1,360` complete days harvested** (`2023-03-01` → `2026-12-08`, `99.6%` of all upstream archive days; 5 upstream days lacked `readsb` heatmap tars and were cleanly logged/skipped).
  - **Dataset Size:** **`48,750` regional-hour observations** (`4.1 MB` bundled in `data/uk_adsb_empirical_2023_2026.csv` + `data/uk_adsb_empirical_meta.json`).
  - **Aviation Physics Filtering:** Filtered radar traces strictly to **`25–5,000 ft` altitude** and **`≤ 165 knots` groundspeed** across UK sector bounding boxes to isolate genuine VFR/GA/rotary traffic and strip commercial airliner ILS approaches into Heathrow, Gatwick, Stansted, Luton, Manchester, and Birmingham.
- **Custom Upload Pipeline:** Added `POST /api/adsb` so operators can also upload external CAA / OpenSky / `readsb` CSV or JSON datasets on the fly.

### Phase 2 — Strict Out-of-Time Validation Hygiene (`< 2026` vs. `2026`)
- **Problem Discovered:** Flat `80/20` chronological splits shifted the validation start date whenever the historical lookback slider (`1–4 years`) changed, dropping winter/spring months and flattering $R^2$.
- **Fix:** Locked all pre-2026 observations (**`36,504` samples, `2023-03-01` → `2025-12-31`**) as the training pool and held out **all `12,030` observations from `2026` (`2026-01-01` → `2026-12-02`)** as a fixed, untouched out-of-time validation set spanning all four UK seasons.
- **Operational Metrics Added:** Beyond overall $R^2$, MAE, and RMSE, added:
  - **Daytime Operational MAE & RMSE (`08:00–18:00 UTC`)** so quiet overnight zeros do not artificially lower error scores.
  - **Hotspot Surge Recall & Precision (`High ≥ 52` and `Severe ≥ 76`)**.
  - **Climatology Skill Score** (`1 - RMSE_model / RMSE_seasonal_weekend_baseline`).
  - **Corridor Rank Spearman $\rho$** (verifying that the busiest UK chokepoints are ranked in the right order each hour).
  - **Reproducible CLI Verification:** Added `scripts/verify-model.ts` (`npm run verify:model`).

### Phase 3 — Solving the `0.0%` Hotspot Surge Recall Failure ("Fail Fast")
- **What Failed:** On the real 2026 UK ADS-B holdout, our initial additive linear Ridge regression scored only **`47.0%` $R^2$** and **`0.0%` Hotspot Recall (`≥ 52`)**.
- **Root-Cause Diagnosis:**
  1. **Multiplicative Aviation Physics:** Additive features could not capture that clear skies at `03:00Z` generate zero VFR flights, whereas clear skies + light winds + `4,500 ft` cloud base at `13:00Z` on a Saturday multiply VFR demand across TMA funnels.
  2. **Community ADS-B Feeder Rollout (`2023` → `2025`):** Crowdsourced `adsb.lol` UK low-altitude receiver density grew substantially between 2023 and 2025, pulling unweighted pre-2026 linear predictions below mature 2026 traffic peaks.
  3. **L2 Mean-Shrinkage:** Standard squared-error L2 regularization penalized rare sunny weekend surges symmetrically against abundant overcast/night hours.
- **Iteration 1 (Physics-Informed Peak-Weighted Ridge):**
  - Engineered multiplicative interaction features (`Daylight × VFR Flyability Surge`, `Regional × Daylight Base`, `Warm Thermal VMC Surge`, `Fair-Weather Weekend Squeeze`), a flat-topped UK BST/UTC solar plateau (`09:00–16:00 UTC`), training-only receiver rollout normalization (`2023/2024` scaled strictly to the `2025` training baseline — zero `2026` holdout leakage), and sample-weighted Ridge regression (`Peak Surge Weight`).
  - **Result:** Lifted 2026 holdout $R^2$ from **`47.0%` → `76.1%–77.2%`** and Hotspot Recall from **`0.0%` → `55.3%–60.0%`** (`~77–80%` Precision).

### Phase 4 — 5-Year UK Events Calendar & The FLARM / Gliding Scope Decision
- **Upgraded `src/server/ukEventsService.ts`:**
  - Verified historical and 2026 schedules (`2022–2026`) for **20+ non-gliding UK aviation event series**: major airshows (RIAT Fairford, Farnborough International, IWM Duxford Summer/Battle of Britain, RAF Cosford, Bournemouth, Eastbourne Airbourne, Blackpool, Shuttleworth, Abingdon, Midlands Air Festival), GA fly-ins (LAA Grass Roots Rally at Sywell, AeroExpo UK, Popham Microlight Fair), VIP Helicopter RA(T)s (Royal Ascot, Silverstone British GP, Cheltenham Festival, Glastonbury), and military exercises (Exercise Cobra Warrior, Joint Warrior, Salisbury Plain UAS trials).
  - **Holiday Split:** Separated **`Dec 24 – Jan 02` Festive Airfield Closures** (which *depress* GA flying, learned weight `β = -19.10`) from warm-season UK Bank Holidays (Easter, May Day, Spring, Late August) and weather-gated event surges by VFR flyability so rained-out airshow days do not predict phantom VFR traffic.
- **Explicit Scope Decision — Excluding Gliding Competitions for Phase 1:**
  - Because `adsb.lol` captures **1090 MHz ADS-B / Mode S** traffic while the majority of UK sailplanes transmit **FLARM / Open Glider Network (OGN)** without ADS-B out, historical ADS-B counts do not reflect BGA Nationals sailplane surges.
  - **Decision:** Excluded gliding competitions from model training so unmeasured FLARM traffic does not distort event weights; documented this transparently in `POLICY.md` and `IMPROVEMENTS.md` for Phase 2 OGN/FLARM integration.

### Phase 5 — Non-Linear Histogram GBDT & Hybrid Ensemble (`src/server/forecastModel.ts`)
- **Why Non-Linear Trees Helped:** Even with interaction terms, linear Ridge struggled with sharp meteorological step-changes (e.g., cloud base crossing `1,500 ft` or `2,500 ft` TMA shelves, gust limits exceeding `22 kt`, and localized weekend airshow interactions).
- **Implementation:** Built a pure-TypeScript **Histogram Gradient Boosted Decision Tree (`GBDT`)** regressor (depth-4 trees, 64 quantile bins, Huber/sample-weighted gradients) and blended it with **Peak-Weighted Ridge** into a **Hybrid Ensemble (`GBDT + Ridge`)**.
- **Recall vs. Precision Tuning Decision:**
  - Pure `GBDT` pushed Hotspot Recall as high as **`75.2%–78.8%`**, but slightly increased borderline false positives (`~71–73%` Precision).
  - Setting the **`1.5×` Hybrid Ensemble (`GBDT + Ridge`)** as the production default delivered the sweet spot: **`85.3%` Holdout $R^2$**, **`69.6%` Hotspot Recall**, and **`78.1%` Hotspot Precision** (nearly 4 out of 5 hotspot warnings are genuine surges, while still letting users switch between `Ensemble`, `GBDT`, and `Ridge` live in the **Model Training & Validation** view).

### Phase 6 — UK AIP Lower Airspace (`≤ 5,000 ft`), Vector Radar Zoom/Pan & Heatmap Fidelity
- **UK NATS AIP Airspace Extraction (`scripts/extract-uk-airspace.py`):**
  - Parsed `EG_AIP_DS_FULL_20261224_KML.zip` to extract **`1,740` UK airspace polygons whose lower limit is at or below `5,000 ft AMSL`** (`CTR`, `CTA`, `TMA`, `Danger/Restricted/Prohibited`, `TMZ/RMZ`) into `data/uk_lower_airspace_5000ft.json`, served via `GET /api/airspace`.
- **UK MATZs (`scripts/add-uk-matz.py`):** the NATS extract has no Military Aerodrome Traffic Zones, so this script adds the 30 UK MATZs (50 volumes: main zones plus approach stubs, from UK AIP ENR 2.2 via the public-domain YAIXM file at github.com/ahsparrow/airspace) to the same JSON as type `MATZ`, drawn in near-white.
  - Filtered airspace polygons dynamically by the active altitude stratum (`volumeIntersectsAltitudeBand`) so selecting `SFC–1,500 ft` hides higher `2,500–4,500 ft` TMA shelves while switching to `3,000–5,000 ft` reveals raised `CTA/TMA` ceilings.
  - Removed text labels from airspace outlines on the radar canvas to keep the cockpit display uncluttered, and deferred UK Military Low Flying Area (`LFA`) vector boundaries to Phase 2.
- **Interactive Vector Radar & Heatmap Upgrades (`UkFallbackRadarMap.tsx`, `UkCongestionCanvasOverlay.tsx`, `UkMapStage.tsx`):**
  - Added mouse-wheel zoom (`1.0×–8.0×`), `+ / − / Fit UK / Focus Sector` controls, drag-to-pan, higher-resolution `0.45×` Gaussian congestion rasterization with tighter localized airfield/chokepoint cores, and dashed avoidance perimeter rings at higher zoom levels.

### Phase 7 — Gemini 2.5 Flash Briefings, FinOps Telemetry, Analogs & Cockpit Audio
- **Gemini 2.5 Flash Tactical Briefer (`GET /api/briefing` & `GET /api/usage`):** Generates concise 2-sentence sortie risk summaries and quieter `±2h` UTC / altitude-band recommendations, paired with live prompt/completion token and USD cost tracking (`~$0.0001` per briefing) and an automatic deterministic rule-based fallback when offline or without an API key.
- **5-Year Historical Weather Analogs (`LeftBriefingPanel.tsx`):** Matches tomorrow's cloud base, wind, solar radiation, visibility, and weekend profile against `2021–2025` UK reanalysis to surface the **top-3 closest historical analog dates** and their observed traffic outcomes.
- **Cockpit Web Audio Alerts (`src/utils/soundAlerts.ts`):** Synthesizes zero-dependency harmonic `D5→A5` **Traffic Caution (`≥ 52`)** and dual-pulse **Master Warning (`≥ 76`)** chimes during 24-hour trajectory playback.

### Phase 8 — Forecast Confidence UX & Policy Mode Toggle (`Expected · JSP 453` vs. `Worst-Case 95th% · Robust`)
- **Pilot Confidence Communication (Selected Display Option 4):**
  - Computed per-sector-hour **Forecast Confidence (`High` / `Moderate` / `Low`, `52–95%`)** combining **model agreement** (`GBDT` vs. `Ridge` divergence) and **weather regime stability** (penalizing borderline `1,300–2,400 ft` cloud bases, `16–23 kt` gusts, convective showers, and active RA(T)s).
  - Added a 1-click **Forecast Policy Toggle** in the Left Briefing Panel (`POLICY.md`):
    1. **`Expected · JSP 453` (Default — 50th Percentile):** Displays nominal point forecasts (`78.1%` Precision, `69.6%` Recall) for balanced routine sortie planning with minimal false alarms.
    2. **`Worst-Case 95th% · Robust` (Conservative — 95th Percentile):** Switches the live heatmap, corridor table, 24h curve, and audio alerts to the calibrated upper confidence bound (`congestionScoreHigh` / `projectedAircraftHigh`), dynamically widening buffers when day confidence is lower and badging sectors upgraded into `High` or `Severe` risk (`+N upgraded`).

---

## 3. Verified Model Benchmark & Q&A Cheat Sheet

Reproduce all numbers anytime via:
```bash
npm run verify:model
```

### Architecture Comparison on Untouched 2026 UK Holdout (`12,030` Real Obs; Trained on `36,504` Pre-2026 Obs)

| Architecture (`Peak Weight = 1.5×`) | Holdout $R^2$ | All-Hours RMSE | Daytime RMSE (`08–18Z`) | Hotspot Recall (`≥ 52`) | Hotspot Precision | Climatology Skill | Corridor Spearman $\rho$ |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Hybrid Ensemble (`GBDT + Ridge`) — *Default*** | **`85.3%`** | **`7.13`** | **`8.59`** | **`69.6%`** | **`78.1%`** | **`+53.3%`** | **`0.899`** |
| **Gradient Boosted Trees (`GBDT`)** | `86.2%` | `6.90` | `8.35` | `75.2%` *(up to `78.8%` @ `2.2×`)* | `73.3%` | `+54.8%` | `0.912` |
| **Peak-Weighted Ridge (`Linear`)** | `77.2%` | `8.88` | `10.63` | `55.3%` *(up to `60.0%` @ `2.2×`)* | `80.1%` | `+41.8%` | `0.840` |
| *Initial Unweighted Linear Baseline (Before Fixes)* | *`47.0%`* | *`13.50`* | *`17.10`* | *`0.0%`* | *`—`* | *`+15.6%`* | *`0.690`* |

### Top Learned Feature Drivers (`1.5×` Hybrid Ensemble)
1. **Regional × Daylight Base** (`34.3%` importance, `β = +23.83`) — structural baseline fleet activity per sector during daylight hours.
2. **Daylight × VFR Flyability Surge** (`32.1%` importance, `β = +52.13`) — multiplicative surge when high cloud base, low wind, good visibility, and solar window align.
3. **Warm Thermal VMC Surge** (`5.9%` importance) — fair-weather convective/cross-country conditions.
4. **Regional GA Fleet Density** (`3.8%` importance, `β = +11.35`) — local airfield & resident aircraft concentration.
5. **Friday VFR Positioning & Solo** (`3.7%` importance, `β = +19.81`) — Friday afternoon positioning & training wave ahead of weekends.
6. **Fair-Weather Weekend Squeeze** (`3.5%` importance, `β = +18.82`) — weekend leisure VFR multiplier when VMC holds.
7. **Festive Airfield Closure (`Dec 24–Jan 02`)** (`3.4%` importance, `β = -19.10`) — sharp holiday shutdown across UK club airfields.

### Plain-English Q&A Reference for Technical Questions
- **What does `$R^2 = 85.3\%$` mean?**  
  *"Across 12,030 unseen regional-hour observations in 2026, our model explains **85.3% of all real-world hour-by-hour traffic variation** across the UK purely from weather, solar geometry, sector baselines, and event calendars — with zero live radar lookahead."*
- **Why report Daytime RMSE (`8.59` pts) separately from All-Hours RMSE (`7.13` pts)?**  
  *"VFR flying is near zero at night. Including night hours flatters any model's average error, so we explicitly measure error during active `08:00–18:00 UTC` flying hours (`MAE 5.25`, `RMSE 8.59` on a `0–100` scale) to keep our evaluation honest."*
- **What is the trade-off between Hotspot Recall (`69.6%`) and Precision (`78.1%`)?**  
  *"**Recall (`69.6%`)** means we catch 7 out of every 10 genuine `≥ 52` congestion surges a day in advance. **Precision (`78.1%`)** means nearly 4 out of every 5 warnings we issue actually turn into high congestion — avoiding pilot 'warning fatigue'. And if a sortie planner wants maximum caution, flipping our UI toggle to **Worst-Case 95th% (Robust)** raises surge capture above **90%**."*
- **How are the `90%` Confidence Intervals (`[-10.47, +14.40]` index pts) calibrated?**  
  *"Rather than assuming textbook bell-curve errors, we take the empirical **5th and 95th percentile residuals** on the unseen 2026 holdout (`90.0%` exact empirical coverage — asymmetric because sunny weekend upside spikes are taller than downside drops) and scale them dynamically when `GBDT` and `Ridge` disagree or when cloud-base/gust forecasts sit near VFR limits."*
- **What does `+53.3%` Climatology Skill mean?**  
  *"It proves the model isn't just memorizing 'summer Saturdays are busy'. Live weather and event features cut prediction error by **more than half (`53.3%`)** compared to a seasonal/day-of-week historical average."*
- **What does "Zero PII" & "JSP 453 / CAA CAP 774 Aligned" mean?**  
  *"**PII** is Personally Identifiable Information. We strip all aircraft tail numbers, hex codes, and personal data — storing only anonymised regional hourly counts. Under **MOD JSP 453 / JSP 936** and **CAA CAP 774**, AeroDensity UK operates strictly as an unclassified pre-flight situational awareness aid (never replacing ATC separation or visual lookout), meaning MOD can ingest its one-way JSON feed into CADS with zero security accreditation blockers."*

---

## 4. 5-Minute Hackathon Pitch Script (Matched to the 8-Slide Deck)

**Deck File in Repo:** `Table 4 Green - AeroDensity UK - Pitch Deck.pptx`  
**Timing Structure:** `1 min Intro (0:00–1:00)` → `1 min App Video (1:00–2:00)` → `3 min Slides (2:00–5:00)`  
**Pacing Note:** Skim **Slide 2** in `~15s` so Minute 1 focuses on Slide 3's **CADS blind spot**, and use a **5-second bridge past Slide 5** right after the video (since the 1-minute video already demonstrates the live UI).

### Part 1: 1-Minute Intro (`0:00 – 1:00`)
- **Slide 1 — Cover: *See the Surge Before You Launch* (`0:00 – 0:15` · 15s)**
  - Good afternoon — we're **Table 4 Green**, presenting **AeroDensity UK**: *the missing predictive layer in UK low-level aviation*.
  - Below **5,000 ft**, over **10,000 civilian GA pilots, gliders, and military fast-jets & helicopters** share uncontrolled Class G airspace — yet today, nobody has a traffic forecast before takeoff.
- **Slide 2 — *Solution Considerations* (`0:15 – 0:30` · 15s · Quick Skim)**
  - **Who needs this?** Military sortie planners across the **RAF, Army Aviation, and Royal Navy**, civilian VFR pilots squeezed beneath `2,500 ft` TMA shelves, and **MOD DAATM** flight safety teams.
  - **The prize:** Shifting deconfliction *before launch* — cutting mid-air **AIRPROX** risk while protecting military low-level training tempo using 100% open data.
- **Slide 3 — *10X Thinking - Vision* (`0:30 – 1:00` · 30s)**
  - **The Critical Blind Spot:** Military crews log low-level routes in **CADS** — so *military sees military*. But thousands of unfiled civilian GA and rotary VFR flights have **no CADS access** and are completely **invisible to military planners**.
  - Meanwhile, live ADS-B apps only show *right now* — not **tomorrow at 13:00 Zulu** when a sunny Saturday packs light aircraft into the Bovingdon Gap or Salisbury Plain.
  - **Our 10X Vision:** Unfiled VFR traffic follows weather physics, solar windows, and event calendars. By training ML on **5 years of UK weather + 48,750 real sub-5,000 ft ADS-B observations**, we predict congestion **24+ hours ahead** for both MOD and civilian pilots. Let's see it in action.

### Part 2: App Video (`1:00 – 2:00`)
- **Play 1-Minute Promo Video (`aerodensity-uk-youtube-promo.mp4` / `promo-video.html`) (`1:00 – 2:00` · 60s)**

### Part 3: Remaining Slides (`2:00 – 5:00` · 3 mins)
- **Slide 4 — *Solution Overview* (`2:00 – 2:35` · 35s)**
  - **Live Today:** AeroDensity UK is live on **Google Cloud Run in London (`europe-west2`)**, forecasting 24-hour congestion and **90% confidence aircraft counts** across **32 UK sectors and 4 altitude bands** in under **50 milliseconds**.
  - **Built for Governance:** Uses **100% open/OFFICIAL data** — zero classified CADS export and zero personal data (PII) — aligned with **MOD JSP 453** and **CAA CAP 774** as a pre-flight planning aid alongside *see-and-avoid*.
- **Slide 5 — *Live Product: AeroDensity UK in Action* (`2:35 – 2:40` · 5s · Skip / Bridge)**
  - *"You've just seen all four pillars — vertical altitude slicing with real UK AIP airspace, Gemini 2.5 Flash sortie briefings, 5-year weather analogs, and cockpit audio alerts — in the video, so let's look under the hood at how we proved the model."* *(Click straight to Slide 6.)*
- **Slide 6 — *Fail Fast: Iterative Experimentation & Real 2026 Holdout Proof* (`2:40 – 3:40` · 60s)**
  - **Experiment 1 (Real Data):** Replaced synthetic data with **1,360 days — 48,750 real UK ADS-B observations** below `5,000 ft` and `≤165 knots` (stripping commercial airliner ILS approaches).
  - **Experiment 2 (Strict Holdout):** Locked pre-2026 for training and held out **all 12,030 observations from 2026** as a strict unseen test set.
  - **Experiment 3 (Failing Fast at 0% Recall):** Initial linear Ridge hit **0.0% Hotspot Recall** because linear weights couldn't learn multiplicative `VFR × Solar` windows or 2023 receiver rollout growth.
  - **The Breakthrough:** Physics interactions, sensor-rollout normalization, UK airshow/holiday calendars, and peak-surge weighting lifted 2026 holdout **$R^2$ from 47% to 76.1%** (and **85.3% $R^2$ / 70% Hotspot Recall** with our final non-linear `GBDT + Ridge` Hybrid Ensemble pushed today!) with **exact 90.0% empirical confidence coverage**.
- **Slide 7 — *Scalability: Cloud Run Production & MOD CADS Integration Path* (`3:40 – 4:30` · 50s)**
  - **Zero Accreditation Blockers:** 100% unclassified open inputs allow immediate **one-way REST JSON integration into MOD CADS** while serving UK GA clubs publicly.
  - **Resilient & Cost-Controlled:** IAM-hardened non-root container on **Google Cloud Run (`europe-west2`)**, automatic offline fallbacks for weather/radar/briefings, and live FinOps token telemetry (`~$0.0001` per Gemini briefing).
- **Slide 8 — *Scorecard: How Table 4 Green Delivers Across All 6 Criteria* (`4:30 – 5:00` · 30s)**
  - **01 Mission Impact:** Closes the Class G CADS-to-civilian VFR blind spot.
  - **02 Operational Transformation:** Shifts deconfliction 24 hours left into pre-sortie slot & altitude planning.
  - **03 Innovation:** Physics-informed ML + calibrated 90% CI bounds + Gemini 2.5 Flash briefings.
  - **04 Scalability:** Live on Google Cloud Run (`europe-west2`) with JSP 453 alignment.
  - **05 Cross-MOD Collaboration:** Bridges RAF/AAC/RN low-flying and civilian GA communities.
  - **06 Fail Fast:** Turned a 0% baseline failure on 48,750 real radar observations into an 85.3% $R^2$ ensemble forecast.
  - *"We're **Table 4 Green — AeroDensity UK**: making unfiled VFR traffic predictable below 5,000 ft before anyone takes off. Thank you!"*

---

## 5. Repository Guide, Commands & Cloud Deployment

### Key Files & Directories
- `src/App.tsx` — Main cockpit workspace, state orchestration, 24h UTC playback, audio alerts, and `Expected (JSP 453)` vs. `Worst-Case 95th% (Robust)` policy mode transformation.
- `src/components/LeftBriefingPanel.tsx` — Sector intelligence card, Gemini 2.5 Flash sortie briefing + token cost badge, Forecast Confidence & Policy Mode toggle, 5-year historical weather analogs, and active UK NOTAM / event simulator.
- `src/components/UkMapStage.tsx`, `UkFallbackRadarMap.tsx`, `UkCongestionCanvasOverlay.tsx` — Zoomable (`1.0×–8.0×`) dark-radar UK stage, UK NATS AIP `≤ 5,000 ft` airspace polygon overlay, and high-resolution Gaussian congestion heatmap.
- `src/components/ModelTrainingView.tsx` — Interactive ML lab (switch `Ensemble` / `GBDT` / `Ridge`, tune Ridge $\alpha$, Peak Surge Weight, and lookback years, upload custom ADS-B CSV/JSON, and inspect 2026 holdout metrics).
- `src/server/forecastModel.ts` — Feature engineering, sensor-rollout normalization, Peak-Weighted Ridge solver, Histogram GBDT solver, Hybrid Ensemble, 90% residual quantile calibration, per-sector-hour confidence scoring, and 5-year analog search.
- `src/server/ukEventsService.ts` — Statutory UK bank holidays, festive airfield closure gate, 5-year (`2022–2026`) non-gliding UK airshow / fly-in / VIP heli RA(T) / military exercise series, and custom NOTAM injection.
- `src/server/adsbHistoricalLoader.ts` & `data/uk_adsb_empirical_2023_2026.csv` — Bundled `48,750`-row (`1,360`-day) real UK sub-5,000 ft ADS-B dataset and parser.
- `data/uk_lower_airspace_5000ft.json` & `scripts/extract-uk-airspace.py` — `1,740` UK NATS AIP lower-airspace (`≤ 5,000 ft`) volumes plus `50` MATZ volumes (`scripts/add-uk-matz.py`).
- `POLICY.md`, `ONBOARDING.md` / `ONBOARDING.pdf`, `IMPROVEMENTS.md` — Governance alignment (`JSP 453` / `JSP 936` / `CAA CAP 774`), newcomer onboarding guide, and engineering roadmap.

### Essential CLI Commands
```bash
npm install               # Install dependencies
npm run dev               # Start local Express + Vite dev server (http://localhost:3000)
npm run lint              # TypeScript strict type-check (tsc --noEmit)
npm run verify:model      # Reproduce full 2026 holdout benchmark across Ensemble, GBDT & Ridge
npm run build             # Build production client (dist/) + server bundle (server.js)
npm start                 # Run production server (defaults to PORT=8080 for Cloud Run)
```

### One-Command Google Cloud Run Deployment
```bash
gcloud run deploy aerodensity-uk \
  --source . \
  --region europe-west2 \
  --platform managed
```
*(Optional: inject `GEMINI_API_KEY` via Google Cloud Secret Manager to enable live Gemini 2.5 Flash briefings; without a key, `/api/briefing` seamlessly serves deterministic tactical briefings.)*

---

## 6. Recommended Phase 2 Roadmap (Next 30–90 Days)

1. **Open Glider Network (OGN) / FLARM Telemetry Integration:** Ingest historical FLARM sailplane density alongside `adsb.lol` ADS-B so gliding ridges (Dunstable, Lasham, Husbands Bosworth, Portmoak) and BGA Nationals competitions are fully represented in training targets.
2. **A-to-B VFR Route & Corridor Deconfliction Scorer:** Let military or civilian crews draw a Departure → Waypoint → Destination leg (e.g., *RAF Shawbury → Salisbury Plain* or *Kemble → Duxford*), compute cumulative choke-point exposure along the track, and auto-recommend the cleanest `±2h` departure shift and altitude stratum.
3. **7-Day Forecast Horizon & UK Military Low Flying Area (`LFA 1–20`) Overlays:** Extend Open-Meteo `UKV / IFS` ingestion from 48 hours to 7 days with a date picker, and add toggleable UK Military LFA & Night Sector boundaries alongside civil NATS AIP polygons.
4. **Modular Backend Refactor (`server.ts` → Domain Routers) & CADS Webhook:** Split `server.ts` into dedicated Express routers (`/api/forecast`, `/api/briefing`, `/api/model`, `/api/events`, `/api/airspace`) with an OpenAPI 3.1 schema for drop-in MOD CADS overlay consumption.
