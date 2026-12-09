#!/usr/bin/env python3
"""
Extract UK lower airspace volumes (lower limit <= 5,000 ft AMSL/AGL)
from the NATS UK AIP KML dataset into data/uk_lower_airspace_5000ft.json.
"""

import json
import math
import os
import re
import xml.etree.ElementTree as ET
import zipfile

ZIP_PATH = "/home/aguser/Desktop/EG_AIP_DS_FULL_20261224_KML.zip"
OUT_PATH = os.path.join(os.path.dirname(__file__), "..", "data", "uk_lower_airspace_5000ft.json")

TARGET_CATEGORIES = {
    "CTR": "CTR",
    "CTA": "CTA",
    "TMA": "TMA",
    "OTHER:TMZ": "TMZ",
    "OTHER:RMZ": "RMZ",
    "Danger": "DANGER",
    "Prohibited": "PROHIBITED",
    "Restricted": "RESTRICTED",
    "D_OTHER": "D_OTHER",
}


def parse_alt_ft(raw: str | None) -> int | None:
    if not raw:
        return None
    s = raw.strip().upper()
    if s in ("SFC", "GND", "SURFACE", "GROUND"):
        return 0
    if s in ("UNL", "UNLIMITED"):
        return 99999
    m = re.match(r"FL\s*(\d+)", s)
    if m:
        return int(m.group(1)) * 100
    m = re.match(r"(\d+)\s*FT", s)
    if m:
        return int(m.group(1))
    return None


def perp_dist(pt: tuple[float, float], a: tuple[float, float], b: tuple[float, float]) -> float:
    dx = b[0] - a[0]
    dy = b[1] - a[1]
    if dx == 0 and dy == 0:
        return math.hypot(pt[0] - a[0], pt[1] - a[1])
    t = ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / (dx * dx + dy * dy)
    t = max(0.0, min(1.0, t))
    return math.hypot(pt[0] - (a[0] + t * dx), pt[1] - (a[1] + t * dy))


def douglas_peucker(pts: list[tuple[float, float]], eps: float) -> list[tuple[float, float]]:
    if len(pts) <= 4:
        return pts
    max_d = 0.0
    idx = 0
    a, b = pts[0], pts[-1]
    for i in range(1, len(pts) - 1):
        d = perp_dist(pts[i], a, b)
        if d > max_d:
            max_d = d
            idx = i
    if max_d > eps:
        left = douglas_peucker(pts[: idx + 1], eps)
        right = douglas_peucker(pts[idx:], eps)
        return left[:-1] + right
    return [a, b]


def parse_coords_text(text: str) -> list[list[float]]:
    pts: list[tuple[float, float]] = []
    for token in text.strip().split():
        parts = token.split(",")
        if len(parts) >= 2:
            try:
                lng = float(parts[0])
                lat = float(parts[1])
                pts.append((lat, lng))
            except ValueError:
                continue
    if len(pts) < 3:
        return []
    # Simplify curved arcs slightly (~250 m tolerance) to keep browser rendering 60fps
    simplified = douglas_peucker(pts, 0.0022)
    if len(simplified) < 3:
        simplified = pts
    # Deduplicate consecutive points and round to 4 decimal places
    out: list[list[float]] = []
    for lat, lng in simplified:
        rlat = round(lat, 4)
        rlng = round(lng, 4)
        if not out or out[-1][0] != rlat or out[-1][1] != rlng:
            out.append([rlat, rlng])
    return out if len(out) >= 3 else []


def load_kml_root() -> ET.Element:
    with zipfile.ZipFile(ZIP_PATH) as zf:
        kmz_name = next(n for n in zf.namelist() if n.endswith(".kmz"))
        with zf.open(kmz_name) as kmz_file:
            import io
            with zipfile.ZipFile(io.BytesIO(kmz_file.read())) as kmz:
                kml_name = next(n for n in kmz.namelist() if n.endswith(".kml"))
                with kmz.open(kml_name) as kml_file:
                    return ET.fromstring(kml_file.read())


def main() -> None:
    ns = {"kml": "http://www.opengis.net/kml/2.2"}
    root = load_kml_root()
    doc = root.find("kml:Document", ns)
    assert doc is not None

    air_folder = next(
        f for f in doc.findall("kml:Folder", ns) if f.findtext("kml:name", "", ns) == "Airspaces"
    )

    volumes = []
    counts_by_type: dict[str, int] = {}

    for sf in air_folder.findall("kml:Folder", ns):
        raw_cat = sf.findtext("kml:name", "", ns)
        if raw_cat not in TARGET_CATEGORIES:
            continue
        airspace_type = TARGET_CATEGORIES[raw_cat]

        for pm in sf.findall(".//kml:Placemark", ns):
            name = (pm.findtext("kml:name", "", ns) or "").strip()
            desc = pm.findtext("kml:description", "", ns) or ""

            low_m = re.search(r"Lower limit:\s*([^<\n]+)", desc)
            up_m = re.search(r"Upper limit:\s*([^<\n]+)", desc)
            cls_m = re.search(r"Class:\s*([^<\n]+)", desc)

            lower_text = low_m.group(1).strip() if low_m else "SFC"
            upper_text = up_m.group(1).strip() if up_m else ""
            airspace_class = cls_m.group(1).strip() if cls_m else ""

            lower_ft = parse_alt_ft(lower_text)
            upper_ft = parse_alt_ft(upper_text)

            if lower_ft is None or lower_ft > 5000:
                continue
            if upper_ft is not None and upper_ft <= 0:
                continue

            rings = []
            for coord_el in pm.findall(".//kml:outerBoundaryIs/kml:LinearRing/kml:coordinates", ns):
                if coord_el.text:
                    ring = parse_coords_text(coord_el.text)
                    if ring:
                        rings.append(ring)

            if not rings:
                continue

            volumes.append({
                "name": name,
                "type": airspace_type,
                "airspaceClass": airspace_class,
                "lowerFt": lower_ft,
                "upperFt": upper_ft if upper_ft is not None else 99999,
                "lowerLabel": lower_text,
                "upperLabel": upper_text or "UNL",
                "rings": rings,
            })
            counts_by_type[airspace_type] = counts_by_type.get(airspace_type, 0) + 1

    payload = {
        "source": "NATS UK AIP Dataset (EG_AIP_DS_FULL_20261224)",
        "maxLowerLimitFt": 5000,
        "totalVolumes": len(volumes),
        "countsByType": counts_by_type,
        "volumes": volumes,
    }

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))

    size_kb = os.path.getsize(OUT_PATH) / 1024
    print(f"Extracted {len(volumes)} UK lower airspace volumes (<=5,000 ft) -> {OUT_PATH} ({size_kb:.1f} KB)")
    print("Breakdown:", json.dumps(counts_by_type, indent=2))


if __name__ == "__main__":
    main()
