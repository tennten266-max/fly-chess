"""Download MaleCNS v1.0 body annotations (CC BY 4.0), verify SHA-256,
and deterministically extract measured 3D somaLocation coordinates for Fly Chess.

Adapted from `scripts/demo_atlas.py` and `scripts/download_data.py` in
Fly Meijin (fly-shogi), Copyright (C) 2026 nyoki-mtl (GPL-3.0-only).
Modifications (2026-12, tennten266-max): Extracts only the 14.48 MB annotations
Feather file (no 1.05 GB edges download), maps measured somaLocation by biological
class (Kenyon_Cell / MBON / DAN / Other) onto Fly Chess neuron indices (0..4499),
and never fabricates artificial coordinates for missing somata.

Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
MaleCNS v1.0 data is licensed under CC BY 4.0 (https://male-cns.janelia.org/).
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import urllib.request

import numpy as np
import pyarrow.feather as feather

ROOT = Path(__file__).resolve().parents[1]
ANNOTATIONS_URL = (
    "https://storage.googleapis.com/flyem-male-cns/v1.0/connectome-data/"
    "flat-connectome/body-annotations-male-cns-v1.0-minconf-0.5.feather"
)
EXPECTED_BYTES = 14483314
EXPECTED_SHA256 = "2177e246113e4cfbf1e7772ec37c6da1955ff22e8063d0b1f833101f99a9a3b2"

RAW_PATH = ROOT / "data/raw/malecns-v1.0/body-annotations-male-cns-v1.0-minconf-0.5.feather"
OUT_PATH = ROOT / "public/malecns-atlas-4500.json"

# Fly Chess 4,500-neuron index layout (matches src/brain/connectome.ts)
TARGET_KC = 2048      # indices 0 .. 2047
TARGET_MBON = 97      # indices 2048 .. 2144
TARGET_DAN = 120      # indices 2145 .. 2264
TARGET_OTHER = 2235   # indices 2265 .. 4499
TOTAL_NEURONS = TARGET_KC + TARGET_MBON + TARGET_DAN + TARGET_OTHER


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def ensure_annotations() -> Path:
    RAW_PATH.parent.mkdir(parents=True, exist_ok=True)
    if not RAW_PATH.exists():
        tmp = RAW_PATH.with_suffix(".partial")
        print(f"Downloading MaleCNS v1.0 annotations ({EXPECTED_BYTES:,} bytes)...", flush=True)
        with urllib.request.urlopen(ANNOTATIONS_URL, timeout=180) as resp, tmp.open("wb") as out:
            while chunk := resp.read(1024 * 1024):
                out.write(chunk)
        if tmp.stat().st_size != EXPECTED_BYTES:
            tmp.unlink(missing_ok=True)
            raise ValueError(f"Size mismatch: expected {EXPECTED_BYTES}, got {tmp.stat().st_size}")
        actual = sha256_file(tmp)
        if actual != EXPECTED_SHA256:
            tmp.unlink(missing_ok=True)
            raise ValueError(f"SHA-256 mismatch: expected {EXPECTED_SHA256}, got {actual}")
        tmp.replace(RAW_PATH)
        print(f"Downloaded & verified SHA-256: {actual}", flush=True)
    else:
        actual = sha256_file(RAW_PATH)
        if RAW_PATH.stat().st_size != EXPECTED_BYTES or actual != EXPECTED_SHA256:
            raise ValueError(f"Existing file checksum mismatch: {actual}")
        print(f"Verified cached annotations SHA-256: {actual}", flush=True)
    return RAW_PATH


def deterministic_sample(pool: list[dict], target: int) -> list[dict]:
    """Deterministically select up to `target` items evenly across a bodyId-sorted pool.
    Never fabricates items if len(pool) < target.
    """
    if len(pool) <= target:
        return list(pool)
    return [pool[(i * len(pool)) // target] for i in range(target)]


def main() -> None:
    source = ensure_annotations()
    table = feather.read_table(
        source, columns=["bodyId", "superclass", "status", "class", "somaLocation"]
    )
    all_rows = table.to_pylist()

    # Exact fly-shogi/scripts/demo_atlas.py base filter & bodyId ascending sort
    rows = sorted(
        (r for r in all_rows if r["superclass"] and r["status"] != "Glia"),
        key=lambda r: r["bodyId"],
    )

    # Exact fly-shogi/scripts/demo_atlas.py brain somaLocation filter (no invented coordinates)
    available = [
        r
        for r in rows
        if r["somaLocation"]
        and not str(r["superclass"]).startswith("vnc")
        and r["somaLocation"][2] < 65000
    ]

    # Exact fly-shogi/scripts/demo_atlas.py normalization across all available brain somata
    coords = np.array([r["somaLocation"] for r in available], dtype=np.float64)
    low, high = coords.min(axis=0), coords.max(axis=0)
    center = (low + high) / 2.0
    scale = float((high - low).max() / 2.0)

    def normalize(loc: list[float]) -> list[float]:
        return ((np.array(loc, dtype=np.float64) - center) / scale).round(5).tolist()

    # Partition available brain neurons by biological class (bodyId order preserved)
    kc_all = [r for r in rows if r["class"] == "Kenyon_Cell"]
    mbon_all = [r for r in rows if r["class"] == "MBON"]
    dan_all = [r for r in rows if r["class"] == "DAN"]

    kc_avail = [r for r in available if r["class"] == "Kenyon_Cell"]
    mbon_avail = [r for r in available if r["class"] == "MBON"]
    dan_avail = [r for r in available if r["class"] == "DAN"]
    other_avail = [
        r for r in available if r["class"] not in ("Kenyon_Cell", "MBON", "DAN")
    ]

    kc_picked = deterministic_sample(kc_avail, TARGET_KC)
    mbon_picked = deterministic_sample(mbon_avail, TARGET_MBON)
    dan_picked = deterministic_sample(dan_avail, TARGET_DAN)
    other_picked = deterministic_sample(other_avail, TARGET_OTHER)

    # Map strictly onto Fly Chess neuron index ranges (never backfill missing somata)
    nodes: list[dict] = []
    for offset, r in enumerate(kc_picked):
        nodes.append({
            "index": offset,
            "id": str(r["bodyId"]),
            "p": normalize(r["somaLocation"]),
            "group": "kc",
        })
    for offset, r in enumerate(mbon_picked):
        nodes.append({
            "index": TARGET_KC + offset,
            "id": str(r["bodyId"]),
            "p": normalize(r["somaLocation"]),
            "group": "mbon",
        })
    for offset, r in enumerate(dan_picked):
        nodes.append({
            "index": TARGET_KC + TARGET_MBON + offset,
            "id": str(r["bodyId"]),
            "p": normalize(r["somaLocation"]),
            "group": "other",
        })
    for offset, r in enumerate(other_picked):
        nodes.append({
            "index": TARGET_KC + TARGET_MBON + TARGET_DAN + offset,
            "id": str(r["bodyId"]),
            "p": normalize(r["somaLocation"]),
            "group": "other",
        })

    stats = {
        "totalNonGlialAnnotated": len(rows),
        "availableBrainSomata": len(available),
        "missingOrExcludedSomata": len(rows) - len(available),
        "classes": {
            "Kenyon_Cell": {
                "totalAnnotated": len(kc_all),
                "availableBrainSomata": len(kc_avail),
                "target": TARGET_KC,
                "extracted": len(kc_picked),
                "shortfall": max(0, TARGET_KC - len(kc_picked)),
            },
            "MBON": {
                "totalAnnotated": len(mbon_all),
                "availableBrainSomata": len(mbon_avail),
                "target": TARGET_MBON,
                "extracted": len(mbon_picked),
                "shortfall": max(0, TARGET_MBON - len(mbon_picked)),
            },
            "DAN": {
                "totalAnnotated": len(dan_all),
                "availableBrainSomata": len(dan_avail),
                "target": TARGET_DAN,
                "extracted": len(dan_picked),
                "shortfall": max(0, TARGET_DAN - len(dan_picked)),
            },
            "Other": {
                "availableBrainSomata": len(other_avail),
                "target": TARGET_OTHER,
                "extracted": len(other_picked),
                "shortfall": max(0, TARGET_OTHER - len(other_picked)),
            },
        },
        "extractedTotal": len(nodes),
        "targetTotal": TOTAL_NEURONS,
    }

    atlas = {
        "nodes": nodes,
        "totalNeurons": TOTAL_NEURONS,
        "totalEdges": 0,
        "sourceKind": "malecns-v1.0-measured-coordinates",
        "sourceFile": source.name,
        "sourceSha256": EXPECTED_SHA256,
        "geometry": "MaleCNS v1.0 measured somaLocation (brain subsample, normalized identically to fly-shogi; missing somata omitted)",
        "attribution": "FlyEM / MaleCNS v1.0 · CC BY 4.0 (https://male-cns.janelia.org/)",
        "stats": stats,
    }

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    raw_json = json.dumps(atlas, separators=(",", ":"), ensure_ascii=False)
    OUT_PATH.write_text(raw_json, encoding="utf-8")
    out_sha = sha256_file(OUT_PATH)
    print(json.dumps({"output": str(OUT_PATH), "bytes": len(raw_json.encode("utf-8")), "sha256": out_sha, "stats": stats}, indent=2))


if __name__ == "__main__":
    main()
