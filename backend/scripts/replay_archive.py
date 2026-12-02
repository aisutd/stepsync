"""Replay archived pose pairs through the current scorer, streaming the data.

Usage (from backend/):
    python -m scripts.replay_archive [path/to/stepsync-demo-pairs.csv] [--work DIR]

The combined CSV (columns: session, role, then pose columns) is streamed with csv.DictReader and
split into one pose CSV per (session, role), preserving row order and every original value; only
the session and role columns are dropped. Without a combined CSV, complete
uploads/<id>/reference_pose/pose_data.csv + practice_pose/pose_data.csv pairs are used.

Prints one compact row per pair: session prefix, movement/timing/overall, whether the 0.135 timing
retry was used. Never prints poses or full JSON. Expected values live only in the tests.
"""

from __future__ import annotations

import argparse
import csv
import sys
import tempfile
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from app.dtw_compare import compare_csv  # noqa: E402

DEFAULT_ARCHIVE = BACKEND / "stepsync-demo-pairs.csv"


def split_archive(archive: Path, work: Path) -> dict[str, dict[str, Path]]:
    """{session: {"reference": csv, "practice": csv}} written under `work`."""
    work.mkdir(parents=True, exist_ok=True)
    writers: dict[tuple[str, str], tuple] = {}
    pairs: dict[str, dict[str, Path]] = {}
    try:
        with archive.open(newline="", encoding="utf-8-sig") as stream:
            reader = csv.DictReader(stream)
            fields = [f for f in (reader.fieldnames or []) if f not in ("session", "role")]
            for row in reader:
                key = (row["session"], row["role"])
                if key not in writers:
                    path = work / f"{key[0]}-{key[1]}.csv"
                    handle = path.open("w", newline="", encoding="utf-8")
                    writer = csv.DictWriter(handle, fieldnames=fields, extrasaction="ignore")
                    writer.writeheader()
                    writers[key] = (handle, writer)
                    pairs.setdefault(key[0], {})[key[1]] = path
                writers[key][1].writerow(row)
    finally:
        for handle, _ in writers.values():
            handle.close()
    return {s: roles for s, roles in pairs.items() if {"reference", "practice"} <= roles.keys()}


def upload_pairs(uploads: Path) -> dict[str, dict[str, Path]]:
    pairs = {}
    for folder in sorted(uploads.iterdir()) if uploads.is_dir() else []:
        ref, prac = folder / "reference_pose" / "pose_data.csv", folder / "practice_pose" / "pose_data.csv"
        if ref.is_file() and prac.is_file():
            pairs[folder.name] = {"reference": ref, "practice": prac}
    return pairs


def score(pair: dict[str, Path], practice_ms: tuple[int, int] | None = None,
          reference_ms: tuple[int, int] | None = None) -> dict:
    bounds = {}
    if practice_ms:
        bounds.update(practice_start=practice_ms[0] / 1000, practice_end=practice_ms[1] / 1000)
    if reference_ms:
        bounds.update(reference_start=reference_ms[0] / 1000, reference_end=reference_ms[1] / 1000)
    result = compare_csv(pair["reference"], pair["practice"], include_timing=True, **bounds)
    config = (result.get("timing") or {}).get("config") or {}
    return {"movement": result["movementScore"], "timing": result["timingScore"], "overall": result["overallScore"],
            "retry": config.get("max_pose_error") == 0.135, "eligible": result["masteryEligible"]}


def load_pairs(archive: Path | None, work: Path) -> dict[str, dict[str, Path]]:
    if archive and archive.is_file():
        return split_archive(archive, work)
    return upload_pairs(BACKEND / "uploads")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", nargs="?", type=Path, default=DEFAULT_ARCHIVE)
    parser.add_argument("--work", type=Path, default=None)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="stepsync-replay-") as tmp:
        pairs = load_pairs(args.archive, args.work or Path(tmp))
        if not pairs:
            print("no archived pairs found")
            return 1
        for session, pair in sorted(pairs.items()):
            try:
                row = score(pair)
                print(f"{session[:8]} M{row['movement']} T{row['timing']} O{row['overall']}"
                      f"{' retry' if row['retry'] else ''}")
            except ValueError as error:
                print(f"{session[:8]} unscored ({error})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
