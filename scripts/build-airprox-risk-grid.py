"""Build data/airprox_risk_grid.json: the static inputs for the airprox risk layer.

Per ~18 nm cell (0.3 x 0.45 deg) it stores
  e : mean slow (<=120 kt) aircraft present at 25-5,000 ft, at each synoptic hour (06..21Z), from 2025 adsb.lol heatmaps
  f : airprox propensity, i.e. observed / expected-from-traffic airproxes 2014-25, shrunk towards 1
plus the regional climatology of the model's congestion index (2025), the per-exposure hour and month
multipliers, the traffic exponent b, and the calibration constant K.

At run time (src/utils/airproxRisk.ts) the expected airprox rate for a cell and hour is
  lambda = K * (e_h * score / (sectorMultiplier * climAnnual[region][h])) ** b * f * hourMult[h] * monthMult[m]
where score is the forecast 'all' congestion score of the nearest sector.

Airproxes involving a glider are excluded: the exposure has no FLARM traffic, so glider sites would look
falsely risky. Bring them back once FLARM exposure (recorded from Sep 2026) covers a summer.

Inputs are not in the repo: the airprox CSV is derived from the UK Airprox Board catalogues (copyright UKAB,
no stated reuse licence) and the exposure grid comes from scripts/grid-exposure.ts. Only derived per-cell
statistics are written out.

  python3 scripts/build-airprox-risk-grid.py --airprox airprox_lowlevel_ga_2014_2025.csv \
      --exposure exposure_grid.csv --regional data/uk_adsb_empirical_2023_2026.csv --out data/airprox_risk_grid.json
"""
import argparse, calendar, json
from datetime import datetime, timezone
import numpy as np, pandas as pd
import statsmodels.api as sm

ap = argparse.ArgumentParser()
ap.add_argument("--airprox", required=True)
ap.add_argument("--exposure", required=True)
ap.add_argument("--regional", required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--exposure-year", type=int, default=2025)
ap.add_argument("--shrink-k", type=float, default=5.0)
a = ap.parse_args()

CLAT, CLON, LAT0, LON0 = 0.3, 0.45, 49.8, -8.4
HOURS = [6, 9, 12, 15, 18, 21]
DAY_HOURS = [9, 12, 15, 18]

def coarse(lat, lon):
    return np.floor((lat - LAT0) / CLAT).astype(int), np.floor((lon - LON0) / CLON).astype(int)

def non_uk(lat, lon):
    roi = ((lon < -6.0) & (lat < 54.05)) | ((lon < -7.25) & (lat < 55.45)) | ((lon < -6.6) & (lat < 54.15))
    cont = ((lat < 50.2) & (lon > -1.6)) | ((lat < 51.05) & (lon > 1.45))
    return roi | cont

# ---- airproxes (gliders excluded) ----
X = pd.read_csv(a.airprox, dtype={"date_yymmdd": str})
X["date"] = pd.to_datetime("20" + X.date_yymmdd, format="%Y%m%d")
X = X[X.lat.between(LAT0, 59.0) & X.lon.between(LON0, 2.1)]
n_glider = int(X.ac_cats.str.contains("S").sum())
X = X[~X.ac_cats.str.contains("S")].copy()
years = X.date.dt.year.nunique()
X["ci"], X["cj"] = coarse(X.lat, X.lon)

# ---- exposure ----
E = pd.read_csv(a.exposure)
E = E[E.year == a.exposure_year]
E["ci"], E["cj"] = coarse(E.lat, E.lon)
eh = E.groupby(["ci", "cj", "hour_utc"]).slow_mean_ac.sum().unstack("hour_utc").reindex(columns=HOURS).fillna(0.0)
C = pd.DataFrame(index=eh.index)
C["Eday"] = eh[DAY_HOURS].mean(axis=1)
C["N"] = X.groupby(["ci", "cj"]).size()
C = C.fillna(0).reset_index()
C["lat"] = LAT0 + (C.ci + 0.5) * CLAT
C["lon"] = LON0 + (C.cj + 0.5) * CLON
C = C[~non_uk(C.lat, C.lon) & (C.Eday > 0.002)].copy()

# ---- traffic exponent and propensity ----
nb = sm.NegativeBinomial(C.N, sm.add_constant(np.log(C.Eday))).fit(disp=0)
b = float(nb.params.iloc[1])
expected = C.Eday ** b
expected = C.N.sum() * expected / expected.sum()
C["f"] = (C.N + a.shrink_k) / (expected + a.shrink_k)

# ---- per-exposure hour and month multipliers ----
tot_e_h = eh.loc[list(zip(C.ci, C.cj))].sum()
X["syn"] = np.clip(((X.hour_utc + 1.5) // 3) * 3, 6, 21).astype(int)
ah = X.groupby("syn").size().reindex(HOURS).fillna(0)
hour_mult = (ah / tot_e_h) / (ah.sum() / tot_e_h.sum())
R = pd.read_csv(a.regional, parse_dates=["date"])
R25 = R[R.date.dt.year == a.exposure_year]
traffic_m = R[R.date.dt.year <= 2025].groupby(R.date.dt.month).aircraft_25nm.mean()
air_m = X.groupby(X.date.dt.month).size()
month_mult = (air_m / air_m.sum()) / (traffic_m / traffic_m.sum())
# light smoothing over neighbouring months (circular) to damp noise
mm = month_mult.reindex(range(1, 13)).values
month_mult = (np.roll(mm, 1) + 2 * mm + np.roll(mm, -1)) / 4
month_mult = month_mult / np.average(month_mult, weights=traffic_m.reindex(range(1, 13)).values)

# ---- regional climatology of the model target (congestion index) ----
clim = R25.groupby(["region", "hour_utc"]).congestion_index.mean().unstack("hour_utc").reindex(columns=HOURS)
clim_m = R25.groupby(["region", R25.date.dt.month, "hour_utc"]).congestion_index.mean()

# ---- calibrate K: climatological year reproduces the observed yearly airprox count ----
# Cell traffic in month m at synoptic hour h = e_h * clim_m[region][m][h] / climAnnual[region][h].
# Region per cell = region of the nearest app sector (sector list read from the TypeScript source).
import subprocess
sectors = json.loads(subprocess.check_output([
    "node", "--experimental-strip-types", "-e",
    "import('./src/shared/ukAirspace.ts').then(m=>console.log(JSON.stringify(m.UK_SECTORS.map(s=>({id:s.id,lat:s.lat,lng:s.lng,region:s.region})))))",
], stderr=subprocess.DEVNULL))
slat = np.array([s["lat"] for s in sectors]); slng = np.array([s["lng"] for s in sectors])
def nearest(lat, lon):
    d = (slat - lat) ** 2 + ((slng - lon) * np.cos(np.radians(lat))) ** 2
    return sectors[int(np.argmin(d))]
C["region"] = [nearest(r.lat, r.lon)["region"] for r in C.itertuples()]

def interp_hours(vals):
    """hourly 0..23 from synoptic values; 0 outside 06..21Z"""
    out = np.zeros(24)
    out[6:22] = np.interp(np.arange(6, 22), HOURS, vals)
    return out
hm24 = interp_hours(hour_mult.values)
annual = 0.0
by_month = np.zeros(12)
for r in C.itertuples():
    e24 = interp_hours(eh.loc[(r.ci, r.cj)].values)
    ca24 = interp_hours(clim.loc[r.region].values)
    for m in range(1, 13):
        cm24 = interp_hours(clim_m.loc[r.region, m].reindex(HOURS).values)
        with np.errstate(invalid="ignore", divide="ignore"):
            t = np.where(ca24 > 0, e24 * cm24 / ca24, 0.0)
        days = calendar.monthrange(2025, m)[1]
        v = float(np.sum(t ** b * r.f * hm24 * month_mult[m - 1]))
        annual += days * v
        by_month[m - 1] += v
in_cells = int(C.N.sum())
K = (in_cells / years) / annual

out = {
    "meta": {
        "description": "Static inputs for the AeroDensity airprox risk layer (relative risk of a low-level GA airprox).",
        "generatedAtIso": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "airproxSource": "UK Airprox Board yearly catalogues 2014-2025 (GA-involved, manned vs manned, <=5,000 ft). Derived per-cell statistics only; (c) UK Airprox Board.",
        "exposureSource": f"adsb.lol readsb heatmaps {a.exposure_year} (ODbL), aircraft 25-5,000 ft at <=120 kt, 96 sampled days",
        "glidersExcluded": True,
        "gliderAirproxesExcluded": n_glider,
        "airproxesUsed": in_cells,
        "years": years,
        "cellSizeDeg": [CLAT, CLON],
        "synopticHours": HOURS,
        "trafficExponent": round(b, 3),
        "shrinkK": a.shrink_k,
        "K": K,
        "expectedPerYear": round(in_cells / years, 1),
        "typicalPerDayByMonth": [round(K * v, 3) for v in by_month],
        "hourMultiplier": [round(v, 3) for v in hour_mult.values],
        "monthMultiplier": [round(float(v), 3) for v in month_mult],
        "validation": "Fitted 2014-19, tested 2021-25 (gliders excluded): the top 20% of cells by traffic caught 69% of airproxes; traffic x local factor 71%, best log-likelihood.",
    },
    "climAnnual": {reg: [round(float(v), 3) for v in clim.loc[reg].values] for reg in clim.index},
    "cells": [
        {"lat": round(r.lat, 2), "lon": round(r.lon, 3), "e": [round(float(v), 4) for v in eh.loc[(r.ci, r.cj)].values], "f": round(float(r.f), 3)}
        for r in C.itertuples()
    ],
}
json.dump(out, open(a.out, "w"), separators=(",", ":"))
print(json.dumps(out["meta"], indent=1))
print("cells", len(out["cells"]))
