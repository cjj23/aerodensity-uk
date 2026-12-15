#!/usr/bin/env python3
"""
Add UK Military Aerodrome Traffic Zones (MATZs) to data/uk_lower_airspace_5000ft.json.

The NATS AIP KML extract (scripts/extract-uk-airspace.py) only covers civil
controlled airspace and danger/restricted areas. MATZs are published in UK AIP
ENR 2.2 but are not in that extract, so this script takes them from the
public-domain YAIXM airspace file maintained for UK gliding (ASSelect), which
is transcribed from the UK AIP and updated every AIRAC cycle:

    https://github.com/ahsparrow/airspace  (airspace.yaml)

Each MATZ part (the main zone and each approach "stub") becomes its own volume
with type "MATZ", so stubs keep their own lower limit (usually ~1,000 ft AGL).
Running the script again replaces any MATZ volumes already in the file.

Usage:
    python3 scripts/add-uk-matz.py                 # downloads airspace.yaml
    python3 scripts/add-uk-matz.py path/to/airspace.yaml

Needs PyYAML (pip install pyyaml).
"""

import json
import math
import os
import re
import sys
import urllib.request

import yaml

YAIXM_URL = "https://raw.githubusercontent.com/ahsparrow/airspace/master/airspace.yaml"
OUT_PATH = os.path.join(os.path.dirname(__file__), "..", "data", "uk_lower_airspace_5000ft.json")
NM_IN_DEG_LAT = 1 / 60.0
ARC_STEP_DEG = 6.0


def parse_latlon(text: str) -> tuple[float, float]:
    """'513654N 0010545W' -> (51.615, -1.0958)"""
    m = re.match(r"(\d{2})(\d{2})(\d{2}(?:\.\d+)?)([NS])\s+(\d{3})(\d{2})(\d{2}(?:\.\d+)?)([EW])", text.strip())
    if not m:
        raise ValueError(f"Bad coordinate: {text!r}")
    lat = int(m.group(1)) + int(m.group(2)) / 60 + float(m.group(3)) / 3600
    lon = int(m.group(5)) + int(m.group(6)) / 60 + float(m.group(7)) / 3600
    if m.group(4) == "S":
        lat = -lat
    if m.group(8) == "W":
        lon = -lon
    return lat, lon


def parse_radius_nm(text: str) -> float:
    m = re.match(r"([\d.]+)\s*nm", str(text).strip(), re.I)
    if not m:
        raise ValueError(f"Bad radius: {text!r}")
    return float(m.group(1))


def parse_alt(text: str) -> tuple[int, str]:
    s = str(text).strip().upper()
    if s in ("SFC", "GND"):
        return 0, "SFC"
    m = re.match(r"FL\s*(\d+)", s)
    if m:
        return int(m.group(1)) * 100, f"FL{m.group(1)}"
    m = re.match(r"(\d+)\s*FT", s)
    if m:
        return int(m.group(1)), f"{m.group(1)} FT ALT"
    raise ValueError(f"Bad altitude: {text!r}")


def to_local(centre: tuple[float, float], pt: tuple[float, float]) -> tuple[float, float]:
    """Flat-earth offset in nm (east, north) from centre; fine for 5 nm zones."""
    k = math.cos(math.radians(centre[0]))
    return (pt[1] - centre[1]) * 60 * k, (pt[0] - centre[0]) * 60


def from_local(centre: tuple[float, float], east: float, north: float) -> tuple[float, float]:
    k = math.cos(math.radians(centre[0]))
    return centre[0] + north * NM_IN_DEG_LAT, centre[1] + east * NM_IN_DEG_LAT / k


def arc_points(start, end, centre, radius_nm, clockwise):
    """Points along an arc from start to end (start excluded, end included)."""
    sx, sy = to_local(centre, start)
    ex, ey = to_local(centre, end)
    a0 = math.degrees(math.atan2(sy, sx))
    a1 = math.degrees(math.atan2(ey, ex))
    sweep = a1 - a0
    # atan2 angles grow anticlockwise; clockwise arcs sweep negative.
    if clockwise:
        while sweep >= 0:
            sweep -= 360
    else:
        while sweep <= 0:
            sweep += 360
    n = max(2, int(math.ceil(abs(sweep) / ARC_STEP_DEG)))
    pts = []
    for i in range(1, n):
        a = math.radians(a0 + sweep * i / n)
        pts.append(from_local(centre, radius_nm * math.cos(a), radius_nm * math.sin(a)))
    pts.append(end)
    return pts


def boundary_to_ring(boundary: list[dict]) -> list[list[float]]:
    pts: list[tuple[float, float]] = []
    for seg in boundary:
        if "circle" in seg:
            c = seg["circle"]
            centre = parse_latlon(c["centre"])
            r = parse_radius_nm(c["radius"])
            n = int(360 / ARC_STEP_DEG)
            for i in range(n):
                a = math.radians(i * 360 / n)
                pts.append(from_local(centre, r * math.sin(a), r * math.cos(a)))
        elif "line" in seg:
            pts.extend(parse_latlon(p) for p in seg["line"])
        elif "arc" in seg:
            a = seg["arc"]
            if not pts:
                raise ValueError("Arc with no start point")
            pts.extend(
                arc_points(
                    pts[-1],
                    parse_latlon(a["to"]),
                    parse_latlon(a["centre"]),
                    parse_radius_nm(a["radius"]),
                    a.get("dir", "cw") == "cw",
                )
            )
        else:
            raise ValueError(f"Unknown boundary segment: {seg}")

    ring: list[list[float]] = []
    for lat, lon in pts:
        p = [round(lat, 4), round(lon, 4)]
        if not ring or ring[-1] != p:
            ring.append(p)
    if ring and ring[0] != ring[-1]:
        ring.append(ring[0])
    return ring


def load_yaixm(src: str | None) -> dict:
    if src:
        with open(src, encoding="utf-8") as f:
            return yaml.safe_load(f)
    with urllib.request.urlopen(YAIXM_URL, timeout=60) as resp:
        return yaml.safe_load(resp.read())


def main() -> None:
    data = load_yaixm(sys.argv[1] if len(sys.argv) > 1 else None)
    matz = [a for a in data["airspace"] if a.get("localtype") == "MATZ"]

    new_volumes = []
    for zone in matz:
        parts = zone["geometry"]
        for idx, geom in enumerate(parts):
            lower_ft, lower_label = parse_alt(geom["lower"])
            upper_ft, upper_label = parse_alt(geom["upper"])
            if lower_ft > 5000:
                continue
            ring = boundary_to_ring(geom["boundary"])
            if len(ring) < 4:
                continue
            is_stub = lower_ft > 0
            name = f"{zone['name']} MATZ" + (" STUB" if is_stub else "")
            new_volumes.append({
                "name": name,
                "type": "MATZ",
                "airspaceClass": "G",
                "lowerFt": lower_ft,
                "upperFt": upper_ft,
                "lowerLabel": lower_label,
                "upperLabel": upper_label,
                "rings": [ring],
            })

    with open(OUT_PATH, encoding="utf-8") as f:
        payload = json.load(f)

    volumes = [v for v in payload["volumes"] if v.get("type") != "MATZ"] + new_volumes
    counts: dict[str, int] = {}
    for v in volumes:
        counts[v["type"]] = counts.get(v["type"], 0) + 1

    base_source = payload["source"].split(" + ")[0]
    payload["source"] = f"{base_source} + MATZs from UK AIP ENR 2.2 via YAIXM (github.com/ahsparrow/airspace)"
    payload["totalVolumes"] = len(volumes)
    payload["countsByType"] = counts
    payload["volumes"] = volumes

    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))

    print(f"Added {len(new_volumes)} MATZ volumes from {len(matz)} MATZ entries -> {OUT_PATH}")


if __name__ == "__main__":
    main()
