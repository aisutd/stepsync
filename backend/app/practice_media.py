"""Media helpers for practice review: trim validation, mirrored analysis input, mirrored
previews and pose tracks for the synchronized review player.

None of this changes how a take is scored. A trim selects which part of the take reaches
compare_csv, and an explicit mirror reflects the extracted pose data before it does. The scorer,
its orientation matching and its thresholds stay in dtw_compare.py.
"""

import csv
import logging
import math
import shutil
import subprocess
from pathlib import Path

from .config import Settings
from .video import VideoError, read_metadata

logger = logging.getLogger(__name__)

MIN_PRACTICE_MS = 500
# Container durations and decoded timestamps differ slightly; allow this much past the end.
DURATION_TOLERANCE_MS = 150

# MediaPipe pose landmark ids that trade places when the image is flipped left to right.
_PAIRS = ((1, 4), (2, 5), (3, 6), (7, 8), (9, 10), (11, 12), (13, 14), (15, 16), (17, 18),
          (19, 20), (21, 22), (23, 24), (25, 26), (27, 28), (29, 30), (31, 32))
MIRROR_LANDMARKS = {**{a: b for a, b in _PAIRS}, **{b: a for a, b in _PAIRS}}
# Image coordinates in [0, 1] flip around 0.5; hip-relative and world coordinates around 0.
_IMAGE_X = ("x_norm", "smooth_x_norm")
_CENTERED_X = ("hip_relative_x_norm", "smooth_hip_relative_x_norm", "world_x")

# Joints drawn by the review overlay (nose, arms, legs).
TRACK_JOINTS = (0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28)
TRACK_HZ = 15.0
MAX_TRACK_FRAMES = 900


class TrimError(ValueError):
    pass


def practice_interval(start_ms: int | None, end_ms: int | None) -> tuple[int, int] | None:
    """Both trim endpoints or neither; increasing and at least MIN_PRACTICE_MS long."""
    if start_ms is None and end_ms is None:
        return None
    if start_ms is None or end_ms is None:
        raise TrimError("Send both practice_start_ms and practice_end_ms to trim the attempt.")
    if start_ms < 0 or end_ms <= start_ms:
        raise TrimError("The trimmed attempt must end after it starts.")
    if end_ms - start_ms < MIN_PRACTICE_MS:
        raise TrimError("The trimmed attempt is too short to score (under 0.5 s). Select a longer part.")
    return start_ms, end_ms


def check_interval_in_media(interval: tuple[int, int], duration_ms: float) -> tuple[int, int]:
    """Reject a trim that starts or ends past the recording; clamp decoder rounding at the end."""
    start, end = interval
    if not math.isfinite(duration_ms) or duration_ms <= 0:
        raise TrimError("The recording's length couldn't be read, so the trim can't be checked.")
    if start >= duration_ms or end > duration_ms + DURATION_TOLERANCE_MS:
        raise TrimError(f"The trim goes past the end of the recording ({duration_ms / 1000:.2f} s).")
    end = min(end, int(duration_ms))
    if end - start < MIN_PRACTICE_MS:
        raise TrimError("The trimmed attempt is too short to score (under 0.5 s). Select a longer part.")
    return start, end


def media_duration_ms(path: Path) -> float:
    return read_metadata(path).duration_seconds * 1000


def display_size(path: Path) -> tuple[int, int]:
    """Width and height as the video is shown, after its rotation metadata."""
    metadata = read_metadata(path)
    if metadata.rotation_degrees in (90, 270):
        return metadata.height, metadata.width
    return metadata.width, metadata.height


def mirror_pose_csv(source: Path, destination: Path) -> Path:
    """Reflect a pose CSV left to right: flip x and exchange left/right landmark labels.

    Used for an explicitly mirrored practice take, so the analysis input matches what the dancer
    saw. Timestamps, confidences and every other column are copied unchanged.
    """
    with source.open(newline="", encoding="utf-8-sig") as stream, \
            destination.open("w", newline="", encoding="utf-8") as out:
        reader = csv.DictReader(stream)
        fields = reader.fieldnames or []
        writer = csv.DictWriter(out, fieldnames=fields)
        writer.writeheader()
        for row in reader:
            try:
                landmark = int(row.get("landmark_id", ""))
            except ValueError:
                landmark = None
            if landmark is not None and landmark in MIRROR_LANDMARKS:
                row["landmark_id"] = str(MIRROR_LANDMARKS[landmark])
                if "landmark_name" in row and row["landmark_name"]:
                    row["landmark_name"] = _swap_side(row["landmark_name"])
            for key in _IMAGE_X:
                row[key] = _flip(row.get(key), lambda x: 1 - x) if key in row else row.get(key)
            for key in _CENTERED_X:
                row[key] = _flip(row.get(key), lambda x: -x) if key in row else row.get(key)
            writer.writerow({k: row.get(k) for k in fields})
    return destination


def _flip(value, transform):
    if value in (None, ""):
        return value
    try:
        number = float(value)
    except ValueError:
        return value
    return repr(transform(number)) if math.isfinite(number) else value


def _swap_side(name: str) -> str:
    return name.replace("left", "\x00").replace("right", "left").replace("\x00", "right")


def pose_track(csv_path: Path, width: int, height: int, *, start_s: float | None = None,
               end_s: float | None = None, mirrored: bool = False) -> dict:
    """Overlay points for the review player, on the clip's own timeline.

    Image coordinates come straight from pose extraction (normalized to the upright frame). Frames
    without a reliable body are left out, so the overlay shows a gap rather than a guess. At most
    TRACK_HZ samples per second and MAX_TRACK_FRAMES samples are returned.
    """
    samples: dict[float, dict[int, tuple[float, float]]] = {}
    with csv_path.open(newline="", encoding="utf-8-sig") as stream:
        for row in csv.DictReader(stream):
            try:
                t = float(row["timestamp_ms"]) / 1000
                joint = int(row["landmark_id"])
            except (KeyError, TypeError, ValueError):
                continue
            if joint not in TRACK_JOINTS or not math.isfinite(t):
                continue
            if start_s is not None and t < start_s - 1e-6:
                continue
            if end_s is not None and t > end_s + 1e-6:
                continue
            if str(row.get("pose_present", "1")).strip().lower() in ("0", "false", "no"):
                continue
            if str(row.get("landmark_reliable", "1")).strip().lower() in ("0", "false", "no"):
                continue
            try:
                if any(row.get(k) not in (None, "") and float(row[k]) < 0.5 for k in ("visibility", "presence")):
                    continue
                x, y = float(row["x_norm"]), float(row["y_norm"])
            except (KeyError, TypeError, ValueError):
                continue
            if not (math.isfinite(x) and math.isfinite(y)) or not (-0.1 <= x <= 1.1 and -0.1 <= y <= 1.1):
                continue
            if mirrored:
                joint, x = MIRROR_LANDMARKS.get(joint, joint), 1 - x
            samples.setdefault(t, {})[joint] = (x, y)

    times = sorted(t for t, points in samples.items() if len(points) >= 4)
    span = (times[-1] - times[0]) if times else 0
    interval = max(1 / TRACK_HZ, span / MAX_TRACK_FRAMES if span else 0)
    frames, last = [], None
    for t in times:
        if last is not None and t - last < interval - 1e-6:
            continue
        last = t
        points = samples[t]
        frames.append({"t": round(t, 3), "points": [[j, round(points[j][0], 4), round(points[j][1], 4)]
                                                    for j in sorted(points)]})
    return {"width": int(width), "height": int(height), "sampleInterval": round(interval, 4),
            "mirrored": bool(mirrored), "joints": list(TRACK_JOINTS), "frames": frames[:MAX_TRACK_FRAMES]}


def make_mirrored_preview(source: Path, destination: Path, settings: Settings) -> Path:
    """Write a left-right flipped MP4 of a take, keeping its audio when it has any.

    The app plays this file for a mirrored take so the player's own controls stay upright.
    """
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise VideoError("ffmpeg_missing", "Mirroring needs FFmpeg on the backend. Install it with: brew install ffmpeg")
    command = [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", str(source),
               "-map", "0:v:0", "-map", "0:a:0?", "-t", str(settings.max_duration_seconds + 1),
               "-vf", "hflip,scale=trunc(iw/2)*2:trunc(ih/2)*2",
               "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
               "-c:a", "aac", "-movflags", "+faststart", str(destination)]
    try:
        result = subprocess.run(command, capture_output=True, timeout=120, check=False)
    except subprocess.TimeoutExpired as error:
        destination.unlink(missing_ok=True)
        raise VideoError("transcode_timeout", "Mirroring the recording timed out. Try a shorter recording.") from error
    if result.returncode or not destination.is_file() or destination.stat().st_size == 0:
        destination.unlink(missing_ok=True)
        logger.error("Mirrored preview failed: %s", result.stderr.decode(errors="replace")[-500:])
        raise VideoError("transcode_failed", "The recording couldn't be mirrored. Try recording it again.")
    return destination


def orient_to_learner(result: dict, mirrored: bool) -> None:
    """Name the dancer's anatomical side in feedback for an explicitly mirrored take.

    Three joint frames are involved. The scorer reports `joints` in the frame of the CSV it was given
    (after undoing its own automatic reflection) and `referenceJoints` on the tutorial. An explicitly
    mirrored take reached the scorer through mirror_pose_csv, so left/right there are swapped relative to
    the raw recording, whose MediaPipe labels are the dancer's anatomical sides. The review track for
    a mirrored take is built with the same swap (pose_track(mirrored=True)), so `joints` already index
    the displayed overlay.

    Adds learnerBodyPart/learnerJoints (raw recording, anatomical) and displayJoints (recording overlay)
    to each position annotation, and for a mirrored take rewrites bodyPart, message and section feedback
    to the anatomical side, so the same physical recording gets the same words either way. Codes,
    referenceJoints and scores are left as the scorer produced them.
    """
    swap = _swap_side if mirrored else (lambda text: text)
    for event in result.get("annotations") or []:
        if event.get("category") == "timing":
            continue
        display = list(event.get("joints") or [])
        learner = [MIRROR_LANDMARKS.get(j, j) for j in display] if mirrored else display
        if mirrored:
            event["bodyPart"] = swap(event.get("bodyPart") or "")
            event["message"] = swap(event.get("message") or "")
        event.update(learnerBodyPart=event.get("bodyPart"), learnerJoints=learner, displayJoints=display)
    if mirrored:
        for step in result.get("steps") or []:
            if isinstance(step.get("feedback"), str):
                step["feedback"] = swap(step["feedback"])
