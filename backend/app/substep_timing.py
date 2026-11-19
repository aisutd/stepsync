"""Legacy experimental kinematic substeps, retained for detector comparisons.

The production scorer now uses anchor_timing.py with its existing DTW path.

This detects movement phases, not named/choreographic steps. All thresholds are
provisional policy in torso-length units and seconds; no learned features or AI.
"""

import math
from statistics import median

from .motion_timing import MAX_TRACKING_GAP, segment_motion

TURN_WINDOW_FRACTION = 0.08
MIN_EXCURSION = 0.15
MATCH_LIMIT = 0.40  # mean joint distance, in torso lengths


def _distance(a, b):
    shared = a.xyz.keys() & b.xyz.keys()
    if len(shared) < 6:
        return math.inf
    return sum(math.dist(a.xyz[j], b.xyz[j]) for j in shared) / len(shared)


def detect_boundaries(frames):
    """Pause edges plus prominent velocity valleys / large trajectory turns.

    Uses dense observations: sparse keyframes cannot locate a slowdown reliably.
    Every returned boundary is an observed frame time, including pause edges.
    """
    # Low absolute floor: the relative threshold carries most of the decision,
    # so uniformly slow gestures are not automatically classified as pauses.
    span = frames[-1].time-frames[0].time if len(frames) > 1 else 0
    motion = segment_motion(frames, min_speed=.06/max(span,.5),
                            smooth_window=max(.03,.02*span),
                            min_pause=max(.15,.04*span), min_motion=max(.15,.03*span))
    # A low-speed turnaround can last longer than the pause threshold without
    # being a hold. Require approximately stationary positions as well as QoM.
    intervals = []
    for interval in motion["intervals"]:
        if intervals:
            hold = [p for p in frames if intervals[-1]["end"] <= p.time <= interval["start"]]
            excursion = max((math.dist(p.xyz[j], hold[0].xyz[j])
                             for p in hold for j in p.xyz.keys() & hold[0].xyz.keys()), default=0)
            if excursion > .03:
                intervals[-1] = {"start": intervals[-1]["start"], "end": interval["end"]}
                continue
        intervals.append(interval)
    motion["intervals"] = intervals
    result = {"status": motion["status"], "boundaries": [],
              "intervals": motion["intervals"], "coverage": motion.get("coverage", 0)}
    if motion["status"] != "ok":
        return result
    start, end = motion["intervals"][0]["start"], motion["intervals"][-1]["end"]
    # A fraction of observed movement duration makes the spatial turn test less
    # sensitive to a uniformly faster/slower rendition of the same gesture.
    turn_window = max(.15, (end-start)*TURN_WINDOW_FRACTION)
    min_substep = max(.20, (end-start)*.06)
    if motion["coverage"] < 0.85 or any(
        b.time-a.time > MAX_TRACKING_GAP for a,b in zip(frames, frames[1:])
        if a.time < end and b.time > start
    ):
        return {**result, "status": "insufficient_tracking"}
    edges = [{"time": start, "kind": "start"}, {"time": end, "kind": "end"}]
    for before, after in zip(motion["intervals"], motion["intervals"][1:]):
        edges.extend([{"time": before["end"], "kind": "pause_start"},
                      {"time": after["start"], "kind": "pause_end"}])

    samples = motion["samples"]
    sample_times = [s["end"] for s in samples]
    times = [p.time for p in frames]
    from bisect import bisect_left

    candidates = []
    for p in frames:
        t = p.time
        if t-start < min_substep or end-t < min_substep:
            continue
        # Do not put extra boundaries inside a detected hold.
        if not any(interval["start"] < t < interval["end"] for interval in motion["intervals"]):
            continue
        a = frames[max(0, bisect_left(times, t-turn_window-1e-9))]
        b = frames[min(len(frames)-1, bisect_left(times, t+turn_window-1e-9))]
        shared = a.xyz.keys() & p.xyz.keys() & b.xyz.keys()
        if len(shared) < 6 or p.time-a.time < .15 or b.time-p.time < .15:
            continue
        incoming = [p.xyz[j][axis]-a.xyz[j][axis] for j in sorted(shared) for axis in (0,1)]
        outgoing = [b.xyz[j][axis]-p.xyz[j][axis] for j in sorted(shared) for axis in (0,1)]
        ni = math.sqrt(sum(v*v for v in incoming))
        no = math.sqrt(sum(v*v for v in outgoing))
        excursion = min(max(math.dist(a.xyz[j], p.xyz[j]) for j in shared),
                        max(math.dist(b.xyz[j], p.xyz[j]) for j in shared))
        if excursion < MIN_EXCURSION:
            continue
        cosine = sum(x*y for x,y in zip(incoming,outgoing)) / max(1e-9, ni*no)
        local = samples[bisect_left(sample_times, a.time):bisect_left(sample_times, b.time+1e-9)]
        left = [s["qom"] for s in local if s["end"] < t]
        right = [s["qom"] for s in local if s["end"] > t]
        here = next((s["qom"] for s in local if abs(s["end"]-t) < 1e-6), None)
        valley = (here is not None and left and right
                  and here <= min(s["qom"] for s in local) + 1e-9
                  and here <= .65*min(max(left),max(right)))
        if cosine <= .20 or valley:
            strength = (1-cosine)*excursion + (1 if valley else 0)
            candidates.append((strength, {"time": t, "kind": "slowdown" if valley else "direction_change"}))
    # Keep the strongest nearby transition, rather than every sample in a turn.
    for _, boundary in sorted(candidates, key=lambda item: item[0], reverse=True):
        if all(abs(boundary["time"]-edge["time"]) >= min_substep-1e-9 for edge in edges):
            edges.append(boundary)
    result["boundaries"] = sorted(edges, key=lambda edge: edge["time"])
    return result


def measure_substeps(ref, usr):
    """Match independently detected boundaries in order; measure adjacent pairs.

    Skip unmatched boundaries. Never infer a boundary timestamp by stretching the
    reference clock. Constant recording lead-in cancels in interval durations.
    """
    reference, practice = detect_boundaries(ref), detect_boundaries(usr)
    result = {"method": "kinematic_substeps_v1", "status": "unavailable", "score": None,
              "reference": reference, "practice": practice, "substeps": []}
    if reference["status"] != "ok" or practice["status"] != "ok":
        return {**result, "reason": "Not enough continuously tracked movement for substep timing."}
    rb, ub = reference["boundaries"], practice["boundaries"]
    rf, uf = {p.time:p for p in ref}, {p.time:p for p in usr}
    # Sequence alignment permits missing/extra transitions instead of assigning
    # two unrelated phases merely because they have the same ordinal number.
    n,m = len(rb),len(ub)
    costs = [[math.inf]*(m+1) for _ in range(n+1)]
    parents = {}
    costs[0][0] = 0
    skip = .30
    for i in range(n+1):
        for j in range(m+1):
            if i and costs[i-1][j]+skip < costs[i][j]:
                costs[i][j],parents[i,j] = costs[i-1][j]+skip,(i-1,j)
            if j and costs[i][j-1]+skip < costs[i][j]:
                costs[i][j],parents[i,j] = costs[i][j-1]+skip,(i,j-1)
            if not i or not j:
                continue
            r,u = rb[i-1],ub[j-1]
            endpoints = {"start","end","pause_start","pause_end"}
            if (r["kind"] in endpoints or u["kind"] in endpoints) and r["kind"] != u["kind"]:
                continue
            distance = _distance(rf[r["time"]], uf[u["time"]])
            rp = (r["time"]-rb[0]["time"])/(rb[-1]["time"]-rb[0]["time"])
            up = (u["time"]-ub[0]["time"])/(ub[-1]["time"]-ub[0]["time"])
            if distance <= MATCH_LIMIT and abs(rp-up) <= .40:
                cost = costs[i-1][j-1]+distance+.10*abs(rp-up)
                if cost <= costs[i][j]:
                    costs[i][j],parents[i,j] = cost,(i-1,j-1)
    matches = []
    i,j = n,m
    while i or j:
        a,b = parents[i,j]
        if a == i-1 and b == j-1:
            matches.append((i-1,j-1))
        i,j = a,b
    matches.reverse()
    substeps = []
    for (ri,ui),(rj,uj) in zip(matches,matches[1:]):
        # Both detected phase sequences must agree that these are adjacent.
        if rj != ri+1 or uj != ui+1:
            continue
        rd,ud = rb[rj]["time"]-rb[ri]["time"],ub[uj]["time"]-ub[ui]["time"]
        if min(rd,ud) < .15:
            continue
        ratio = ud/rd
        substeps.append({"referenceStart": rb[ri]["time"], "referenceEnd": rb[rj]["time"],
                         "practiceStart": ub[ui]["time"], "practiceEnd": ub[uj]["time"],
                         "referenceDuration": rd, "practiceDuration": ud,
                         "durationDifferenceSeconds": ud-rd, "durationRatio": ratio,
                         "kind": "hold" if rb[ri]["kind"] == "pause_start" else "movement",
                         "score": round(100*math.exp(-abs(math.log(ratio))))})
    result["substeps"] = substeps
    rcovered = sum(s["referenceDuration"] for s in substeps)
    ucovered = sum(s["practiceDuration"] for s in substeps)
    coverage = min(rcovered/(rb[-1]["time"]-rb[0]["time"]),
                   ucovered/(ub[-1]["time"]-ub[0]["time"]))
    result["matchedCoverage"] = coverage
    if not substeps or coverage < .60:
        return {**result, "reason": "Too few corresponding movement boundaries were detected."}
    # Duration-weighted errors: slow and fast intervals cannot cancel each other.
    error = sum(s["referenceDuration"]*abs(math.log(s["durationRatio"])) for s in substeps)/rcovered
    return {**result, "status": "ok", "score": round(100*math.exp(-error)),
            "paceRatio": median(s["durationRatio"] for s in substeps),
            "meanAbsoluteDurationErrorSeconds": sum(abs(s["durationDifferenceSeconds"]) for s in substeps)/len(substeps)}
