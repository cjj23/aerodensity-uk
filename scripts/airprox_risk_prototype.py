"""Airprox-vs-traffic prototype (read-only analysis, not part of the app build).

Inputs
  --airprox  CSV from the UK Airprox Board yearly catalogues, filtered to
             GA-involved, manned-vs-manned airproxes at or below 5,000 ft (2014-2025)
  --exposure gridded adsb.lol exposure from scripts/grid-exposure.ts
             (mean aircraft present, 25-5,000 ft, by year x synoptic hour, 0.1 x 0.15 deg)
Outputs (to --out): figures, cell tables and a summary JSON.
"""
import argparse, json, os
import numpy as np, pandas as pd
import statsmodels.api as sm
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ap = argparse.ArgumentParser()
ap.add_argument("--airprox", required=True)
ap.add_argument("--exposure", required=True)
ap.add_argument("--regional", required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--clat", type=float, default=0.3)
ap.add_argument("--clon", type=float, default=0.45)
ap.add_argument("--no-glider", action="store_true", help="drop airproxes involving a glider (exposure has no FLARM traffic)")
ap.add_argument("--ecol", default="slow_mean_ac", help="exposure column: slow_mean_ac (<=120 kt) or ga_mean_ac (<=165 kt)")
a = ap.parse_args()
os.makedirs(a.out, exist_ok=True)
S = {}

# ---------- airprox ----------
X = pd.read_csv(a.airprox, dtype={"date_yymmdd": str})
X["date"] = pd.to_datetime("20" + X.date_yymmdd, format="%Y%m%d")
X["year"] = X.date.dt.year
X["month"] = X.date.dt.month
X["dow"] = X.date.dt.dayofweek
X = X[(X.lat.between(49.8, 59.0)) & (X.lon.between(-8.4, 2.1))].copy()
S["airprox_in_grid"] = int(len(X))
S["airprox_by_risk"] = X.risk.value_counts().to_dict()
S["airprox_by_mix"] = X.sector_mix.value_counts().to_dict()
X["glider"] = X.ac_cats.str.contains("S")
if a.no_glider:
    S["gliders_dropped"] = int(X.glider.sum())
    X = X[~X.glider].copy()

# ---------- exposure ----------
E = pd.read_csv(a.exposure)
day = E[E.hour_utc.isin([9, 12, 15, 18])]
# daytime mean aircraft present per fine cell, averaged over years (2023-25)
fine = day.groupby(["lat", "lon"])[[a.ecol, "all_mean_ac"]].sum().reset_index()
fine[[a.ecol, "all_mean_ac"]] /= day.groupby(["year", "hour_utc"]).ngroups  # mean over year x hour slots
ey = day.groupby("year")[a.ecol].sum() / day.groupby("year").hour_utc.nunique()
S["exposure_total_by_year"] = ey.round(1).to_dict()

def coarse(lat, lon):
    return (np.floor((lat - 49.8) / a.clat).astype(int), np.floor((lon + 8.4) / a.clon).astype(int))

fine["ci"], fine["cj"] = coarse(fine.lat, fine.lon)
C = fine.groupby(["ci", "cj"]).agg(E=(a.ecol, "sum"), Eall=("all_mean_ac", "sum")).reset_index()
X["ci"], X["cj"] = coarse(X.lat, X.lon)
cnt = lambda d: d.groupby(["ci", "cj"]).size()
C = C.set_index(["ci", "cj"])
C["N"] = cnt(X)
C["N_train"] = cnt(X[X.year <= 2019])
C["N_test"] = cnt(X[X.year >= 2021])
C["N_AB"] = cnt(X[X.risk.isin(["A", "B"])])
C["N_glider"] = cnt(X[X.glider])
C = C.fillna(0).reset_index()
C["clat"] = 49.8 + (C.ci + 0.5) * a.clat
C["clon"] = -8.4 + (C.cj + 0.5) * a.clon
def non_uk(lat, lon):
    roi = ((lon < -6.0) & (lat < 54.05)) | ((lon < -7.25) & (lat < 55.45)) | ((lon < -6.6) & (lat < 54.15))
    cont = ((lat < 50.2) & (lon > -1.6)) | ((lat < 51.05) & (lon > 1.45))
    return roi | cont
C = C[~non_uk(C.clat, C.clon)].copy()
# keep cells with some measurable traffic (drops open sea / no coverage)
C = C[C.E > 0.002].copy()
S["cells"] = int(len(C))
S["airprox_in_cells"] = int(C.N.sum())

# ---------- A: power law N ~ E^b ----------
def pois(y, x, offset=None):
    m = sm.GLM(y, sm.add_constant(np.log(x)), family=sm.families.Poisson(), offset=offset).fit()
    return m

def negbin(y, x):
    return sm.NegativeBinomial(y, sm.add_constant(np.log(x))).fit(disp=0)

for col in ["E", "Eall"]:
    m = negbin(C.N, C[col])
    b, (lo, hi) = m.params.iloc[1], m.conf_int().iloc[1]
    S[f"exponent_{col}"] = dict(b=round(b, 2), ci95=[round(lo, 2), round(hi, 2)])
m = negbin(C.N_AB, C.E)
S["exponent_E_riskAB"] = dict(b=round(m.params.iloc[1], 2), ci95=[round(v, 2) for v in m.conf_int().iloc[1]])
Cng = C.copy(); Cng["N_ng"] = Cng.N - Cng.N_glider
m = negbin(Cng.N_ng, Cng.E)
S["exponent_E_no_glider"] = dict(b=round(m.params.iloc[1], 2), ci95=[round(v, 2) for v in m.conf_int().iloc[1]])
S["spearman_N_vs_E"] = round(C[["N", "E"]].corr(method="spearman").iloc[0, 1], 3)

# ---------- B: out-of-time test (train 2014-19, test 2021-25) ----------
ntr, nte = C.N_train.sum(), C.N_test.sum()
def ll(mu, y):
    mu = np.maximum(mu, 1e-9)
    return float((y * np.log(mu) - mu).sum())
models = {}
models["uniform (every cell equal)"] = np.full(len(C), nte / len(C))
for name, p in [("exposure (E^1)", C.E), ("exposure squared (E^2)", C.E ** 2)]:
    models[name] = nte * p / p.sum()
mb = negbin(C.N_train, C.E); bb = mb.params.iloc[1]
models[f"exposure^b fitted on train (b={bb:.2f})"] = nte * C.E ** bb / (C.E ** bb).sum()
# historic counts, smoothed (add-k)
hist = C.N_train + 0.5
models["past airprox counts only"] = nte * hist / hist.sum()
# exposure x shrunk local ratio (empirical Bayes, gamma prior strength k)
base = C.E ** bb; base = ntr * base / base.sum()
best = None
for k in [1, 2, 3, 5, 8, 12]:
    r = (C.N_train + k) / (base + k)
    mu = nte * base * r / (base * r).sum()
    best = max(best or (-1e18, None, None), (ll(mu, C.N_test), k, mu), key=lambda t: t[0])
models[f"exposure^b x shrunk local factor (k={best[1]})"] = best[2]
res = []
y = C.N_test.values
for name, mu in models.items():
    mu = np.asarray(mu)
    order = np.argsort(-mu)
    top10 = y[order[: max(1, len(y) // 10)]].sum() / y.sum()
    top20 = y[order[: max(1, len(y) // 5)]].sum() / y.sum()
    res.append(dict(model=name, loglik=round(ll(mu, y), 1), top10pct_cells_capture=round(top10, 3), top20pct_cells_capture=round(top20, 3)))
S["out_of_time"] = dict(train_airprox=int(ntr), test_airprox=int(nte), results=res)

# ---------- C: timing ----------
hr = X.hour_utc.value_counts().sort_index()
S["airprox_by_hour"] = hr.to_dict()
eh = E.groupby("hour_utc")[a.ecol].sum() / E.groupby("hour_utc").year.nunique()
S["exposure_by_synoptic_hour"] = eh.round(1).to_dict()
X["syn"] = (np.clip(((X.hour_utc + 1.5) // 3) * 3, 6, 21)).astype(int)
ah = X.groupby("syn").size()
S["airprox_per_exposure_by_hour_rel"] = (ah / eh / (ah.sum() / eh.sum())).round(2).to_dict()
R = pd.read_csv(a.regional, parse_dates=["date"])
R = R[R.date.dt.year <= 2025]
R["month"] = R.date.dt.month
R["wkend"] = R.date.dt.dayofweek >= 5
em = R.groupby("month").aircraft_25nm.mean()
am = X.groupby("month").size() / X.year.nunique()
S["airprox_per_exposure_by_month_rel"] = ((am / am.sum()) / (em / em.sum())).round(2).to_dict()
S["airprox_share_by_month"] = (am / am.sum()).round(3).to_dict()
S["exposure_share_by_month"] = (em / em.sum()).round(3).to_dict()
ew = R.groupby("wkend").aircraft_25nm.mean()
aw = X.groupby(X.dow >= 5).size()
per_day_a = aw / pd.Series({False: 5, True: 2})
S["weekend_vs_weekday"] = dict(airprox_per_day_ratio=round(per_day_a[True] / per_day_a[False], 2),
                               traffic_ratio=round(ew[True] / ew[False], 2),
                               traffic_ratio_squared=round((ew[True] / ew[False]) ** 2, 2))
yr = X.groupby("year").size()
S["airprox_by_year"] = yr.to_dict()

# ---------- D: hotspots relative to exposure ----------
k = best[1]
base_all = C.E ** S["exponent_E"]["b"]
base_all = C.N.sum() * base_all / base_all.sum()
C["expected"] = base_all
C["factor"] = (C.N + k) / (C.expected + k)
C["excess"] = C.N - C.expected
top = C.sort_values("factor", ascending=False).head(15)
S["hotspots_high_factor"] = top[["clat", "clon", "N", "expected", "factor", "N_glider"]].round(2).to_dict("records")
low = C[C.expected > 5].sort_values("factor").head(8)
S["coldspots_low_factor"] = low[["clat", "clon", "N", "expected", "factor"]].round(2).to_dict("records")
C.round(4).to_csv(os.path.join(a.out, "airprox_vs_exposure_cells.csv"), index=False)
json.dump(S, open(os.path.join(a.out, "summary.json"), "w"), indent=1, default=str)

# ---------- figures ----------
fig, ax = plt.subplots(1, 3, figsize=(18, 9), dpi=110)
ext = [-8.4, 2.1, 49.8, 59.0]
grid = np.full((int(9.2 / a.clat) + 1, int(10.5 / a.clon) + 1), np.nan)
def paint(col, transform=lambda v: v):
    g = grid.copy()
    for _, r in C.iterrows(): g[int(r.ci), int(r.cj)] = transform(r[col])
    return g
im = ax[0].imshow(paint("E", np.log10), origin="lower", extent=[ -8.4, -8.4 + grid.shape[1]*a.clon, 49.8, 49.8 + grid.shape[0]*a.clat], cmap="viridis", aspect=1.6)
ax[0].scatter(X.lon, X.lat, s=3, c="w", alpha=0.6)
ax[0].set_title("GA exposure 2023-25 (log10 mean aircraft present, daytime)\nwhite dots: low-level GA airproxes 2014-25")
plt.colorbar(im, ax=ax[0], shrink=0.6)
im = ax[1].imshow(paint("N"), origin="lower", extent=[ -8.4, -8.4 + grid.shape[1]*a.clon, 49.8, 49.8 + grid.shape[0]*a.clat], cmap="magma", aspect=1.6)
ax[1].set_title("Airprox count per cell (2014-25)")
plt.colorbar(im, ax=ax[1], shrink=0.6)
im = ax[2].imshow(paint("factor", np.log2), origin="lower", extent=[ -8.4, -8.4 + grid.shape[1]*a.clon, 49.8, 49.8 + grid.shape[0]*a.clat], cmap="RdBu_r", vmin=-2.5, vmax=2.5, aspect=1.6)
ax[2].set_title("Local factor: observed / expected-from-exposure\n(log2, shrunk; red = more airproxes than traffic explains)")
plt.colorbar(im, ax=ax[2], shrink=0.6)
for x in ax: x.set_xlim(-6.5, 2.0); x.set_ylim(49.8, 58.8)
plt.tight_layout(); plt.subplots_adjust(top=0.88); plt.savefig(os.path.join(a.out, "airprox_vs_exposure_map.png"))

fig, ax = plt.subplots(1, 2, figsize=(12, 4.5), dpi=110)
ax[0].loglog(C.E, C.N + 0.3, ".", alpha=0.5)
xs = np.logspace(np.log10(C.E.min()), np.log10(C.E.max()), 50)
for b, lab in [(1, "slope 1"), (2, "slope 2"), (S["exponent_E"]["b"], f"fitted {S['exponent_E']['b']}")]:
    c = C.N.sum() / (C.E ** b).sum()
    ax[0].plot(xs, c * xs ** b, label=lab)
ax[0].set_xlabel("cell GA exposure (mean aircraft present)"); ax[0].set_ylabel("airproxes 2014-25 (+0.3)")
ax[0].legend(); ax[0].set_title("Airproxes vs traffic per ~18 nm cell")
ms = range(1, 13)
ax[1].plot(ms, [S["airprox_share_by_month"].get(m, 0) for m in ms], "o-", label="airprox share")
ax[1].plot(ms, [S["exposure_share_by_month"].get(m, 0) for m in ms], "s-", label="traffic share")
e2 = np.array([S["exposure_share_by_month"][m] for m in ms]) ** 2; e2 /= e2.sum()
ax[1].plot(ms, e2, "--", label="traffic² share")
ax[1].set_xlabel("month"); ax[1].legend(); ax[1].set_title("Seasonality")
plt.tight_layout(); plt.savefig(os.path.join(a.out, "airprox_scaling_and_season.png"))
print(json.dumps(S, indent=1, default=str))
