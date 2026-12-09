# AeroDensity UK — Digital, AI & Operational Assurance Policy (`JSP 453` vs. `Robust`)

This document defines the digital governance, data provenance, AI dependability guardrails, and selectable operational forecast policies implemented in **AeroDensity UK** for UK low-altitude (`< 5,000 ft AMSL`) airspace situational awareness.

---

## 1. Operational Policy Profiles in the Live Cockpit (`JSP 453` vs. `Robust`)

Operators and pilots can switch the live forecast map, corridor breakdown table, 24-hour trajectory curve, and cockpit audio alerts between two policy profiles:

| Dimension | `Expected · JSP 453` *(Default Baseline)* | `Worst-Case 95th% · Robust` *(Conservative Deconfliction)* |
| :--- | :--- | :--- |
| **Statistical Target** | **50th-percentile nominal point forecast** (`congestionScore` / `projectedAircraft`) from the `1.5×` Hybrid Ensemble (`GBDT + Ridge`). | **95th-percentile upper confidence bound** (`congestionScoreHigh` / `projectedAircraftHigh` — top of the calibrated 90% prediction interval). |
| **2026 Out-of-Time Holdout Trade-Off** | **High warning reliability (`78.1%` Precision**, `69.6%` Hotspot Recall, `85.3%` $R^2$) — minimizes false alarms during routine mission planning. | **High surge catch-rate (`90%+` upper-tail coverage)** — deliberately accepts cautionary margin around borderline `40–51` sectors so VFR/MOD transit planners avoid unexpected fair-weather surges. |
| **Dynamic Uncertainty Scaling** | Displays per-sector-hour **Forecast Confidence (`High` / `Moderate` / `Low`, `52–95%`)** based on GBDT-vs-Ridge agreement and marginal VFR weather sensitivity (`1,300–2,400 ft` ceiling, `16–23 kt` gusts, showers, active RA(T)s). | Dynamically widens the 95th-percentile buffer during lower-confidence meteorological or NOTAM regimes and flags sectors upgraded across `High (≥52)` or `Severe (≥76)` thresholds. |
| **Primary Use Case** | Standard pre-flight briefing, airfield resource planning, and balanced corridor comparison. | Conservative route deconfliction, student solo / high-value sortie routing, and airspace pinch-point avoidance. |

---

## 2. Alignment Against UK MOD **JSP 453** & Defence AI Standards

**JSP 453** (*Digital Policies and Standards for Defence*), alongside **JSP 440** (*Defence Manual of Security*), **JSP 604** (*Network Joining Rules*), and **JSP 936** (*Dependable Artificial Intelligence in Defence*), establishes Secure-by-Design, interoperability, and assurance expectations for digital capabilities.

| Governance Pillar | MOD JSP 453 / JSP 936 Requirement | AeroDensity UK Implementation |
| :--- | :--- | :--- |
| **Advisory & Safety Boundary (Human-in-the-Loop)** | Decision-support AI must clearly bound operational authority and never replace certified safety-critical ATM/ATC separation (**JSP 936**, **MAA RA 2330**). | Explicit advisory boundary across UI, API, and documentation: pre-flight situational awareness only; zero automated flight-control or ATC separation authority. |
| **Data Provenance & Open Licensing** | Full lineage, licensing clarity, and zero ingestion of unaccredited/classified or PII datasets on open cloud infrastructure (**JSP 453 / JSP 440**). | 100% open, auditable datasets: `adsb.lol` historical `readsb` UK `< 5,000 ft` archive (**ODbL**), Open-Meteo `ECMWF IFS / ERA5` & `UKMO UKV` (**CC-BY 4.0**), and UK NATS AIP lower airspace (`≤ 5,000 ft`). |
| **Out-of-Time Model Verification & Explainability** | Models must be auditable, reproducible via CLI, and validated out-of-sample without temporal leakage (**JSP 936 Dependable AI**). | Strict `< 2026` training (`36,504` obs) vs. unseen `2026` holdout (`12,030` obs) reproducible via `npm run verify:model`, exposing feature weights, split gains, and calibrated 90% empirical coverage (`90.0%`). |
| **Known Sensor Limitations (Scope Transparency)** | Document sensor blind spots so operators do not over-rely on partial coverage. | Explicitly documents that historical training targets capture **ADS-B** (`≤ 165 kt`, `25–5,000 ft`) and under-represent **FLARM-only gliders** and non-transponding aircraft; gliding competitions are excluded from training until OGN/FLARM integration. |
| **Secure-by-Design Cloud Hosting** | Containerized, least-privilege runtime with zero hardcoded secrets and deterministic offline fallbacks (**JSP 453 / Cloud Run**). | Multi-stage non-secret `Dockerfile` on `PORT=8080`, environment-injected optional keys (`.env` gitignored; Secret Manager recommended in production), and deterministic fallbacks if external weather or LLM APIs are unreachable. |
