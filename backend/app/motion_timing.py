"""Skeletal quantity-of-motion segmentation and measured timestamp timing.

Input positions are extractor-provided hip-relative, torso-normalized XY values.
QoM here means mean joint speed, not pixel/silhouette QoM or physical energy.
Thresholds and score scales are provisional policy; all features come from frames.
See docs/timing-method.md for sources, tradeoffs and limitations.
"""

import math
from statistics import median

# Units are seconds and torso lengths/second. Never differentiate across a gap.
MAX_TRACKING_GAP = 0.30
SMOOTH_WINDOW = 0.12
MIN_MOTION = 0.20
MIN_PAUSE = 0.25
MIN_SPEED = 0.04
POSE_MATCH_LIMIT = 0.20
JITTER_ALLOWANCE = 0.10
DRIFT_SCALE = 0.35


def segment_motion(frames, *, min_speed=MIN_SPEED, smooth_window=SMOOTH_WINDOW,
                   min_pause=MIN_PAUSE, min_motion=MIN_MOTION):
    """Find sustained movement bouts; unknown tracking intervals are not pauses.

    Each speed sample covers two real observation timestamps. Median smoothing
    uses a time window, not a frame count. Hysteresis prevents threshold chatter.
    Internal pauses remain in the outer movement envelope for timing assessment.
    """
    samples = []
    for before, now in zip(frames, frames[1:]):
        dt = now.time - before.time
        shared = before.xyz.keys() & now.xyz.keys()
        if not 0 < dt <= MAX_TRACKING_GAP or len(shared) < 6:
            continue
        speed = sum(math.dist(before.xyz[j], now.xyz[j]) for j in shared) / len(shared) / dt
        samples.append({"start": before.time, "end": now.time, "speed": speed})
    if not samples:
        return {"status": "insufficient_tracking", "intervals": [], "samples": []}

    # Smooth only within contiguous observed runs; never across missing data.
    runs = []
    for sample in samples:
        if not runs or sample["start"] > runs[-1][-1]["end"] + 1e-6:
            runs.append([])
        runs[-1].append(sample)
    for run in runs:
        left = right = 0
        for sample in run:
            while run[left]["end"] < sample["end"] - smooth_window / 2 - 1e-9:
                left += 1
            while right < len(run) and run[right]["end"] <= sample["end"] + smooth_window / 2 + 1e-9:
                right += 1
            sample["qom"] = median(s["speed"] for s in run[left:right])

    ordered = sorted(s["qom"] for s in samples)
    typical_peak = ordered[int(0.9 * (len(ordered) - 1))]
    low = max(min_speed, typical_peak * 0.10)
    high = max(2 * min_speed, typical_peak * 0.20)
    intervals = []
    for run in runs:
        start = pause = None
        for sample in run:
            if start is None:
                if sample["qom"] >= high:
                    start = sample["start"]
                continue
            if sample["qom"] < low:
                if pause is None:
                    pause = sample["start"]
                if sample["end"] - pause >= min_pause - 1e-9:
                    if pause - start >= min_motion - 1e-9:
                        intervals.append({"start": start, "end": pause})
                    start = pause = None
            else:
                pause = None
        if start is not None and run[-1]["end"] - start >= min_motion - 1e-9:
            intervals.append({"start": start, "end": run[-1]["end"]})

    observed = sum(s["end"] - s["start"] for s in samples)
    span = frames[-1].time - frames[0].time
    return {
        "status": "ok" if intervals else "no_detectable_motion",
        "intervals": intervals,
        "coverage": observed / span if span > 0 else 0,
        "startThreshold": high, "stopThreshold": low,
        "samples": samples,
    }


def _summary(segmentation):
    return {key: value for key, value in segmentation.items() if key != "samples"}


def measure_timing(ref, usr, path, ref_motion, usr_motion, pose_error):
    """Fit user_time = offset + pace_ratio * reference_time to matched poses.

    Use time-separated, monotonic pose correspondences. A median slope separates
    constant pace from nonuniform drift; a fitted offset absorbs recording lead-in.
    Repeated DTW cells are collapsed, never counted as hesitation. Fit quality is
    gated by observed motion, tracking continuity and matched temporal coverage.
    """
    result = {"method": "qom_timestamp_v1", "status": "unavailable",
              "referenceMotion": _summary(ref_motion), "practiceMotion": _summary(usr_motion)}

    def unavailable(reason):
        return {**result, "reason": reason, "score": None}

    if ref_motion["status"] != "ok" or usr_motion["status"] != "ok":
        return unavailable("Not enough observed movement in both videos.")
    if min(ref_motion["coverage"], usr_motion["coverage"]) < 0.85:
        return unavailable("Too much missing pose tracking for timing.")
    r0, r1 = ref_motion["intervals"][0]["start"], ref_motion["intervals"][-1]["end"]
    u0, u1 = usr_motion["intervals"][0]["start"], usr_motion["intervals"][-1]["end"]
    # A long internal tracking loss must not become an apparent pause or speedup.
    for frames, start, end in ((ref, r0, r1), (usr, u0, u1)):
        if any(b.time - a.time > MAX_TRACKING_GAP
               for a, b in zip(frames, frames[1:]) if a.time < end and b.time > start):
            return unavailable("Tracking is interrupted inside the movement.")

    candidates = {}
    for i, j in path:
        if (r0 <= ref[i].time <= r1 and u0 <= usr[j].time <= u1
                and pose_error(ref[i], usr[j]) <= POSE_MATCH_LIMIT):
            candidates.setdefault(i, []).append(j)
    anchors = []
    last_j = -1
    for i, js in sorted(candidates.items()):
        # Choose a real matched frame, not a synthesized midpoint timestamp.
        j = js[len(js) // 2]
        if j > last_j:
            anchors.append((ref[i].time, usr[j].time))
            last_j = j
    if len(anchors) < 4:
        return unavailable("Too few distinct matching poses for timing.")
    rspan = anchors[-1][0] - anchors[0][0]
    uspan = anchors[-1][1] - anchors[0][1]
    if rspan < 0.5 or min(rspan / (r1-r0), uspan / (u1-u0)) < 0.60:
        return unavailable("Matching poses do not cover enough of the movement.")

    # Bound pairwise work for long dances, keeping real endpoints/observations.
    fit = [anchors[i] for i in sorted({round(k * (len(anchors)-1) / min(100, len(anchors)-1))
                                     for k in range(min(100, len(anchors)-1)+1)})]
    slopes = [(v-u)/(b-a) for k, (a, u) in enumerate(fit)
              for b, v in fit[k+1:] if b-a >= max(0.5, rspan * 0.20)]
    if not slopes:
        return unavailable("Matching timestamps are too close together.")
    ratio = median(slopes)
    offset = median(u - ratio*r for r, u in anchors)
    # Time-weight residuals so dense keyframe regions don't dominate the score.
    residuals = [abs(u - (offset + ratio*r)) for r, u in anchors]
    drift = sum((residuals[k] + residuals[k+1]) / 2 * (b[0]-a[0])
                for k, (a,b) in enumerate(zip(anchors, anchors[1:]))) / rspan
    pace_score = 100 * math.exp(-abs(math.log(ratio)))
    consistency_score = 100 * math.exp(-max(0, drift-JITTER_ALLOWANCE)/DRIFT_SCALE)
    score = round(pace_score * consistency_score / 100)
    return {
        **result, "status": "ok", "score": score,
        "paceRatio": ratio, "offsetSeconds": offset,
        "meanDriftSeconds": drift, "paceScore": round(pace_score),
        "consistencyScore": round(consistency_score),
        "durationRatio": (u1-u0)/(r1-r0),
        "matchedCoverage": {"reference": rspan/(r1-r0), "practice": uspan/(u1-u0)},
        "anchors": [{"referenceTime": r, "practiceTime": u,
                     "driftSeconds": u-(offset+ratio*r)} for r,u in anchors],
    }
