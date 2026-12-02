"""Private, content-addressed reuse of raw pose extraction for repeated uploads.

Pose extraction of identical video bytes has produced slightly different timestamps between runs,
so the same take could score differently. Here a completed extraction is stored under a key made
from the SHA-256 of the ORIGINAL uploaded bytes (not a filename or a transcoded file, whose
container metadata can change) and an extraction version (extractor script, model file and
normalization settings). An identical upload under the same version reuses the first accepted
extraction. Trim, mirror, scoring, coaching and progress are still computed per attempt; only the
raw pose CSV is shared.

Entries live in <data directory>/pose-cache/, next to the other backend-only pose results. No route
serves this folder. Each entry is built in a private temp folder, validated and published with one
atomic directory rename, so a reader never sees a partial entry and two concurrent extractions
can't both win: the first rename is the accepted extraction and the other request uses it. Within
one process a per-key lock also keeps a concurrent identical request from extracting at all. An
entry that fails validation (missing/changed CSV, missing scoring columns) is discarded and
regenerated. Entries unused for the retention period are swept.
"""

from __future__ import annotations

import csv
import hashlib
import json
import logging
import os
import shutil
import threading
import time
import uuid
from pathlib import Path
from typing import Callable

logger = logging.getLogger(__name__)

CACHE_FORMAT = 1
DEFAULT_TTL_SECONDS = 14 * 24 * 3600
SWEEP_EVERY_SECONDS = 3600
_CHUNK = 1024 * 1024


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        while chunk := stream.read(_CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


_file_hashes: dict[tuple, str] = {}


def _cached_file_hash(path: Path) -> str:
    """SHA-256 of a mostly static file (extractor script, model), memoized by size and mtime."""
    try:
        stat = path.stat()
    except OSError:
        return "missing"
    key = (str(path), stat.st_size, stat.st_mtime_ns)
    if key not in _file_hashes:
        _file_hashes[key] = file_sha256(path)
    return _file_hashes[key]


def extraction_version(script: Path, model: Path, *, target_fps: float, max_width: int, max_height: int) -> str:
    """Everything that changes raw pose output for the same bytes."""
    parts = {"format": CACHE_FORMAT, "script": _cached_file_hash(script), "model": _cached_file_hash(model),
             "fps": target_fps, "width": max_width, "height": max_height}
    return hashlib.sha256(json.dumps(parts, sort_keys=True).encode()).hexdigest()[:32]


def csv_is_scorable(path: Path) -> bool:
    try:
        with path.open(newline="", encoding="utf-8-sig") as stream:
            reader = csv.reader(stream)
            columns = set(next(reader, ()))
            has_row = next(reader, None) is not None
    except (OSError, UnicodeError, csv.Error):
        return False
    return has_row and {"timestamp_ms", "landmark_id"} <= columns and (
        {"hip_relative_x_norm", "hip_relative_y_norm"} <= columns or {"world_x", "world_y", "world_z"} <= columns)


class PoseCache:
    def __init__(self, root: Path, version: str, ttl_seconds: float = DEFAULT_TTL_SECONDS):
        self.root = Path(root)
        self.version = version
        self.ttl_seconds = ttl_seconds
        self._locks: dict[str, threading.Lock] = {}
        self._guard = threading.Lock()
        self._last_sweep = 0.0

    def key(self, content_sha256: str) -> str:
        return hashlib.sha256(f"{content_sha256}:{self.version}".encode()).hexdigest()

    def _entry(self, key: str) -> Path:
        return self.root / "entries" / key[:2] / key

    def _lock(self, key: str) -> threading.Lock:
        with self._guard:
            return self._locks.setdefault(key, threading.Lock())

    def _valid(self, entry: Path, key: str) -> Path | None:
        data, meta_path = entry / "pose_data.csv", entry / "meta.json"
        try:
            meta = json.loads(meta_path.read_text())
        except (OSError, ValueError):
            return None
        if not isinstance(meta, dict) or meta.get("key") != key or meta.get("version") != self.version:
            return None
        if not data.is_file() or file_sha256(data) != meta.get("csv_sha256") or not csv_is_scorable(data):
            return None
        return data

    def _discard(self, entry: Path) -> None:
        trash = self.root / "tmp" / f"trash-{uuid.uuid4().hex}"
        try:
            trash.parent.mkdir(parents=True, exist_ok=True)
            os.replace(entry, trash)
        except OSError:
            return
        shutil.rmtree(trash, ignore_errors=True)

    def extract(self, original: Path, destination_csv: Path, run: Callable[[Path], Path]) -> tuple[Path, bool]:
        """Copy the accepted raw pose CSV for `original`'s bytes to destination_csv.

        `run(work_dir)` performs a fresh extraction into work_dir and returns its CSV path; it runs
        only on a miss. Returns (destination_csv, reused)."""
        self.sweep()
        key = self.key(file_sha256(original))
        entry = self._entry(key)
        with self._lock(key):
            data = self._valid(entry, key)
            reused = data is not None
            if data is None:
                if entry.exists():
                    logger.warning("Discarding an incomplete or corrupt pose cache entry")
                    self._discard(entry)
                data = self._publish(key, entry, run, destination_csv)
            else:
                try:
                    os.utime(entry / "meta.json")  # last use, for retention
                except OSError:
                    pass
        if data != destination_csv:
            destination_csv.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(data, destination_csv)
        return destination_csv, reused

    def _publish(self, key: str, entry: Path, run: Callable[[Path], Path], destination_csv: Path) -> Path:
        staging = self.root / "tmp" / f"build-{uuid.uuid4().hex}"
        staging.mkdir(parents=True)
        try:
            produced = Path(run(staging / "work"))
            if not csv_is_scorable(produced):
                # Nothing usable to cache: hand back exactly what the extractor wrote, as before.
                destination_csv.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(produced, destination_csv)
                return destination_csv
            shutil.copyfile(produced, staging / "pose_data.csv")
            shutil.rmtree(staging / "work", ignore_errors=True)
            meta = {"key": key, "version": self.version, "format": CACHE_FORMAT,
                    "csv_sha256": file_sha256(staging / "pose_data.csv"), "created": time.time()}
            (staging / "meta.json").write_text(json.dumps(meta))
            entry.parent.mkdir(parents=True, exist_ok=True)
            try:
                os.rename(staging, entry)  # atomic; fails if another request already published
            except OSError:
                winner = self._valid(entry, key)
                if winner is None:
                    raise
                return winner  # the first published extraction is the accepted one
            return entry / "pose_data.csv"
        finally:
            shutil.rmtree(staging, ignore_errors=True)

    def sweep(self, now: float | None = None) -> None:
        now = time.time() if now is None else now
        if now - self._last_sweep < SWEEP_EVERY_SECONDS and now >= self._last_sweep:
            return
        self._last_sweep = now
        cutoff = now - self.ttl_seconds
        for meta in (self.root / "entries").glob("*/*/meta.json"):
            try:
                if meta.stat().st_mtime < cutoff:
                    self._discard(meta.parent)
            except OSError:
                pass
        tmp = self.root / "tmp"
        for leftover in tmp.iterdir() if tmp.is_dir() else []:
            try:
                if leftover.stat().st_mtime < now - 3600:
                    shutil.rmtree(leftover, ignore_errors=True)
            except OSError:
                pass
