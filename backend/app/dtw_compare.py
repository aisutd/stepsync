"""StepSync post-session dance comparison from long-format MediaPipe pose CSVs.

Uses 2D joint angles, hip-centered positions, global mirror selection and DTW.
Scores are uncalibrated heuristics: validate against human-rated recordings.
"""

import argparse
import csv
import json
import math
from dataclasses import dataclass
from pathlib import Path
from statistics import median
from .movement_quality import ACTIVE_DISTANCE, assess, display_score, LIMBS as MOVEMENT_JOINTS

JOINTS = (11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28)
ANGLES = {
    "left_elbow": (11, 13, 15), "right_elbow": (12, 14, 16),
    "left_shoulder": (13, 11, 23), "right_shoulder": (14, 12, 24),
    "left_knee": (23, 25, 27), "right_knee": (24, 26, 28),
    "left_hip": (11, 23, 25), "right_hip": (12, 24, 26),
}
REGIONS = {
    "Arms": ("left_elbow", "right_elbow", "left_shoulder", "right_shoulder"),
    "Legs": ("left_knee", "right_knee", "left_hip", "right_hip"),
}
MIRROR_IDS = {11: 12, 12: 11, 13: 14, 14: 13, 15: 16, 16: 15,
              23: 24, 24: 23, 25: 26, 26: 25, 27: 28, 28: 27}
# Landmark-derived measurements contain jitter, so small differences get no penalty.
ANGLE_TOLERANCE = math.radians(5)
POSITION_TOLERANCE = 0.06  # normalized torso lengths


@dataclass
class PoseFrame:
    time: float
    xyz: dict
    angles: dict


def _angle(a, b, c):
    """Planar angle at b in radians; avoid unstable monocular z estimates."""
    ux, uy = a[0] - b[0], a[1] - b[1]
    vx, vy = c[0] - b[0], c[1] - b[1]
    nu, nv = math.hypot(ux, uy), math.hypot(vx, vy)
    if nu < 1e-8 or nv < 1e-8:
        return None
    cos_angle = (ux * vx + uy * vy) / (nu * nv)
    return math.acos(max(-1.0, min(1.0, cos_angle)))


def _make_frame(time, points):
    angles = {}
    for name, (a, b, c) in ANGLES.items():
        if a in points and b in points and c in points:
            angle = _angle(points[a], points[b], points[c])
            if angle is not None:
                angles[name] = angle
    return PoseFrame(time, points, angles)


def read_pose_csv(path, sample_hz=10, min_confidence=.5, reference_start=None, reference_end=None, *, smooth_window=5, keyframes=False, use_raw=True):
    frames = {}
    with open(path, newline='', encoding='utf-8-sig') as f:
        reader = csv.DictReader(f)
        hip = {'hip_relative_x_norm','hip_relative_y_norm'} <= set(reader.fieldnames or [])
        cols = ('hip_relative_x_norm','hip_relative_y_norm') if hip else ('world_x','world_y','world_z')
        if not set(cols) <= set(reader.fieldnames or []):
            raise ValueError('Missing pose coordinate columns')
        for row in reader:
            try:
                t=float(row['timestamp_ms']); j=int(row['landmark_id'])
                if j not in JOINTS or not math.isfinite(t): continue
                if reference_start is not None and t < reference_start*1000: continue
                if reference_end is not None and t > reference_end*1000: continue
                if str(row.get('pose_present','1')).strip().lower() in ('0','false','no'): continue
                if any(not math.isfinite(float(row[k])) or float(row[k]) < min_confidence for k in ('visibility','presence') if row.get(k) not in ('',None)): continue
                selected_cols=cols
                if hip and not use_raw and all(row.get(k) not in (None, "") for k in ("smooth_hip_relative_x_norm", "smooth_hip_relative_y_norm")):
                    selected_cols=("smooth_hip_relative_x_norm", "smooth_hip_relative_y_norm")
                xy=tuple(float(row[k]) for k in selected_cols)
                if not all(map(math.isfinite,xy)): continue
                frames.setdefault(t,{})[j]=xy
            except (ValueError,TypeError,KeyError): continue
    out=[]
    for t,pts in sorted(frames.items()):
        if not {11,12,23,24} <= pts.keys(): continue
        if not hip:
            h=tuple((a+b)/2 for a,b in zip(pts[23],pts[24])); sh=tuple((a+b)/2 for a,b in zip(pts[11],pts[12])); scale=math.dist(h,sh)
            if scale<=1e-6: continue
            pts={j:((v[0]-h[0])/scale,(v[1]-h[1])/scale) for j,v in pts.items()}
        pose=_make_frame(t/1000,pts)
        if len(pts)>=6 and len(pose.angles)>=3: out.append(pose)
    if not isinstance(smooth_window,int) or smooth_window<3 or smooth_window%2==0 or len(out)<smooth_window: return _select_keyframes(out) if keyframes else out
    half=smooth_window//2
    weights=(-3/35,12/35,17/35,12/35,-3/35) if smooth_window==5 else tuple((half+1-abs(k))/(half+1)**2 for k in range(-half,half+1))
    filtered=[]
    for i,p in enumerate(out):
        w=[out[max(0,min(len(out)-1,i+k))] for k in range(-half,half+1)]
        if any(b.time-a.time>.25 for a,b in zip(w,w[1:])): filtered.append(p); continue
        pts={j:tuple(sum(k*f.xyz[j][axis] for k,f in zip(weights,w)) for axis in (0,1)) if all(j in f.xyz for f in w) else v for j,v in p.xyz.items()}
        filtered.append(_make_frame(p.time,pts))
    return _select_keyframes(filtered) if keyframes else filtered

def _select_keyframes(out):
    from .keyframe_identifier import identify_keyframes
    records=[dict(timestamp_ms=p.time*1000,pose_present=True,landmarks=[dict(landmark_id=j,hip_relative_x_norm=v[0],hip_relative_y_norm=v[1]) for j,v in p.xyz.items()]) for p in out]
    indices=set(identify_keyframes(records))
    if len(out)>=3:
        indices.update((0,len(out)-1))
        if len(indices)<3: indices.add(len(out)//2)
    return [out[i] for i in sorted(indices)]


def _mirror_frame(frame):
    """Flip screen x and exchange left/right body labels consistently."""
    points = {MIRROR_IDS[j]: (-xy[0], xy[1]) for j, xy in frame.xyz.items()}
    return _make_frame(frame.time, points)


def pose_error(a, b, *, angle_tolerance=ANGLE_TOLERANCE, position_tolerance=POSITION_TOLERANCE):
    common_angles = set(a.angles) & set(b.angles)
    common_points = set(a.xyz) & set(b.xyz)
    if len(common_angles) < 3 or len(common_points) < 6:
        return 1.0
    def blend(v):
        v=sorted(v)
        return .5*(sum(v)/len(v))+.5*(sum(v[-2:])/2)
    ae=[max(0,abs(a.angles[k]-b.angles[k])-angle_tolerance)/math.pi for k in common_angles]
    pe=[min(1,max(0,math.dist(a.xyz[k],b.xyz[k])-position_tolerance)/1.5) for k in common_points]
    return .5*blend(ae)+.5*blend(pe)


def _dtw(ref, usr, band_fraction=0.35):
    n, m = len(ref), len(usr)
    if n < 3 or m < 3:
        raise ValueError("Not enough usable body poses in one of the videos.")
    band = max(12, math.ceil(max(n, m) * band_fraction))
    previous = {0: 0.0}
    parents = {}
    for i in range(1, n + 1):
        current = {}
        center = i * m / n
        for j in range(max(1, math.floor(center - band)), min(m, math.ceil(center + band)) + 1):
            options = (
                (previous.get(j - 1, float("inf")), (i - 1, j - 1)),
                (previous.get(j, float("inf")) + 1e-9, (i - 1, j)),
                (current.get(j - 1, float("inf")) + 2e-9, (i, j - 1)),
            )
            best, parent = min(options, key=lambda item: item[0])
            if not math.isfinite(best):
                continue
            current[j] = (previous.get(parent[1], float("inf")) if parent[0] == i-1 else current[parent[1]]) + pose_error(ref[i - 1], usr[j - 1])
            parents[(i, j)] = parent
        previous = current
    if m not in previous:
        raise ValueError("Dance lengths differ too much for constrained DTW.")
    path = []
    position = (n, m)
    while position != (0, 0):
        i, j = position
        if i and j:
            path.append((i - 1, j - 1))
        position = parents[position]
    path.reverse()
    return path, previous[m]/max(n,m)


def _avg_path_error(ref, usr, path):
    return sum(pose_error(ref[i], usr[j]) for i, j in path) / len(path)


def _consistent_delta(ref, usr, pairs, measure, min_magnitude, min_fraction=0.70):
    """Return signed median only when enough aligned frames support a correction."""
    values = []
    for i, j in pairs:
        try:
            a = measure(ref[i])
            b = measure(usr[j])
            if a is not None and b is not None and math.isfinite(a) and math.isfinite(b):
                values.append(b - a)
        except (KeyError, ZeroDivisionError):
            continue
    if len(values) < max(3, math.ceil(0.55 * len(pairs))):
        return None
    delta = median(values)
    if abs(delta) < min_magnitude:
        return None
    agreement = sum(1 for x in values if x * delta > 0) / len(values)
    if agreement < min_fraction:
        return None
    return delta


def _location(frame, joint, anchor, axis):
    """Position in torso-length units relative to a nearby body joint."""
    if joint not in frame.xyz or anchor not in frame.xyz:
        return None
    return frame.xyz[joint][axis] - frame.xyz[anchor][axis]


def _outward(frame, joint, anchor, side):
    """Positive when farther sideways from torso; handles front-view orientation."""
    if joint not in frame.xyz or anchor not in frame.xyz:
        return None
    # Use observed shoulder axis to determine image-left / image-right,
    # so corrections still work after a global mirrored-camera transform.
    if 11 not in frame.xyz or 12 not in frame.xyz:
        return None
    sign = 1 if frame.xyz[12][0] > frame.xyz[11][0] else -1
    if side == 'left':
        sign = -sign
    return sign * (frame.xyz[joint][0] - frame.xyz[anchor][0])


def _stable_comparison(ref, usr, pairs, measure, min_change, min_fraction=0.70):
    """Return (reference median, student median, difference) for consistent evidence.

    At least three comparisons and over half the local aligned pairs must have usable
    measurements; at least 70% must agree on the correction direction.
    """
    observations = []
    for i, j in pairs:
        try:
            target = measure(ref[i])
            actual = measure(usr[j])
            if (target is not None and actual is not None
                    and math.isfinite(target) and math.isfinite(actual)):
                observations.append((target, actual))
        except (KeyError, ZeroDivisionError):
            continue
    if len(observations) < max(3, math.ceil(len(pairs) * 0.55)):
        return None
    target = median(v[0] for v in observations)
    actual = median(v[1] for v in observations)
    difference = actual - target
    if abs(difference) < min_change:
        return None
    sign_support = sum(1 for a, b in observations if (b-a) * difference > 0) / len(observations)
    if sign_support < min_fraction:
        return None
    return (target, actual, difference)


def _height_description(height, body_part):
    """Human-readable height relative to shoulder/hip, in normalized torso units."""
    if body_part == 'hand':
        if height < -0.35:
            return 'above shoulder height'
        if height <= 0.20:
            return 'near shoulder height'
        if height <= 0.75:
            return 'between shoulder and waist height'
        return 'down near your waist'
    if height < 0.15:
        return 'near hip height'
    if height < 0.55:
        return 'partway up toward your hip'
    return 'low, below your hip'


def _joint_feedback(ref, usr, pairs):
    """Natural, precise instructor feedback, backed by stable pose differences.

    Describe the visible difference, then the adjustment and why it helps.
    Do not include score labels, degrees, or prefixed 'Coach’s focus'.
    """
    candidates = []
    for side, elbow, wrist, shoulder, hip, knee, ankle in (
        ('left', 13, 15, 11, 23, 25, 27),
        ('right', 14, 16, 12, 24, 26, 28),
    ):
        def add(priority, limb, prose):
            candidates.append((priority, side, limb, prose))

        hand_height = _stable_comparison(
            ref, usr, pairs,
            lambda f, a=wrist, b=shoulder: _location(f, a, b, 1), 0.22)
        if hand_height:
            target, actual, delta = hand_height
            direction = 'higher' if delta > 0 else 'lower'
            target_phrase = _height_description(target, 'hand')
            actual_phrase = _height_description(actual, 'hand')
            add(abs(delta) / 0.35 + .1, 'arm',
                f'Pay attention to your {side} hand here. In the tutorial, it comes {target_phrase}, but yours stays {actual_phrase}. '
                f'Try bringing it {direction} before moving into the next part so your arm matches the dancer’s position.')

        hand_width = _stable_comparison(
            ref, usr, pairs,
            lambda f, a=wrist, b=shoulder, side=side: _outward(f, a, b, side), 0.30)
        if hand_width:
            _, _, delta = hand_width
            if delta > 0:
                prose = (f'Your {side} hand reaches farther out to the side than in the tutorial. '
                         f'Bring that arm a little closer to your body so its position matches the dancer’s more closely.')
            else:
                prose = (f'Your {side} arm stays too close to your body compared with the tutorial. '
                         f'Reach farther to the side to complete the shape of the movement.')
            add(abs(delta) / 0.45, 'arm', prose)

        elbow_bend = _stable_comparison(
            ref, usr, pairs,
            lambda f, name=f'{side}_elbow': math.degrees(f.angles[name]) if name in f.angles else None,
            15.0)
        if elbow_bend:
            _, _, delta = elbow_bend
            if delta > 0:
                prose = (f'Your {side} arm is a little too straight in this part. Notice how the dancer keeps more bend at the elbow. '
                         f'Try relaxing that arm into the same bent position before moving on.')
            else:
                prose = (f'You keep your {side} elbow more bent than the tutorial dancer. '
                         f'Extend that arm farther so you finish with a more open, defined position.')
            add(abs(delta) / 25.0, 'arm', prose)

        knee_height = _stable_comparison(
            ref, usr, pairs,
            lambda f, a=knee, b=hip: _location(f, a, b, 1), 0.20)
        if knee_height:
            target, actual, delta = knee_height
            target_phrase = _height_description(target, 'knee')
            if delta > 0:
                prose = (f'You’ve got the basic step, but your {side} knee isn’t coming up quite as high as the dancer’s. '
                         f'Try lifting it toward {target_phrase} before you move on to the next beat.')
            else:
                prose = (f'You lift your {side} knee higher than the tutorial dancer does here. '
                         f'Keep the lift smaller and match the reference knee height more closely.')
            add(abs(delta) / 0.35 + .1, 'leg', prose)

        knee_width = _stable_comparison(
            ref, usr, pairs,
            lambda f, a=knee, b=hip, side=side: _outward(f, a, b, side), 0.23)
        if knee_width:
            _, _, delta = knee_width
            if delta > 0:
                prose = (f'You’re getting the movement, but watch your {side} knee. It comes a little too far out to the side compared with the dancer in the tutorial. '
                         f'Try keeping it closer to your other leg as you go through the step. That will make the movement look cleaner and more controlled.')
            else:
                prose = (f'Watch your {side} knee here. You’re keeping it closer to your other leg than the dancer does. '
                         f'Let it move a little farther out to the side so you can finish the step with the same shape.')
            add(abs(delta) / 0.35, 'leg', prose)

        knee_bend = _stable_comparison(
            ref, usr, pairs,
            lambda f, name=f'{side}_knee': math.degrees(f.angles[name]) if name in f.angles else None,
            15.0)
        if knee_bend:
            _, _, delta = knee_bend
            if delta > 0:
                prose = (f'Your {side} leg is straighter than the tutorial dancer’s during this move. '
                         f'Keep a little more bend in that knee so your leg matches the intended shape.')
            else:
                prose = (f'Watch your {side} leg as you finish this move. You’re keeping that knee bent longer than the dancer does. '
                         f'Try straightening the leg a little more before going into the next step, so the finish looks sharper.')
            add(abs(delta) / 25.0, 'leg', prose)

    candidates.sort(key=lambda item: item[0], reverse=True)
    selected, used = [], set()
    for _priority, side, limb, prose in candidates:
        if (side, limb) in used:
            continue
        selected.append(prose)
        used.add((side, limb))
        if len(selected) == 2:
            break
    return ' '.join(selected)


def _match_label(score):
    """Qualitative interpretation of a heuristic score, NOT percent accuracy."""
    if score >= 90:
        return 'Very close match'
    if score >= 75:
        return 'Good match — a few things to improve'
    if score >= 60:
        return 'Recognizable move — focus on the biggest difference'
    return 'Needs another try — compare the key positions'


def _resample_uniform(frames,hz=10.0,max_gap=.30):
    if not frames:return []
    samples=[];i=0;t=frames[0].time
    while t<=frames[-1].time+1e-9:
        while i+1<len(frames) and frames[i+1].time<t:i+=1
        a=frames[i]
        if i==len(frames)-1:
            pts=dict(a.xyz);crosses_gap=False
        else:
            b=frames[i+1];gap=b.time-a.time;crosses_gap=gap>max_gap
            f=max(0,min(1,(t-a.time)/gap)) if gap else 0
            pts={j:tuple(x+f*(y-x) for x,y in zip(v,b.xyz[j])) if j in b.xyz else v for j,v in a.xyz.items()}
        if len(pts)>=6:samples.append((round(t,6),pts,crosses_gap))
        t+=1.0/hz
    return samples

def _limb_travel(frames,joints=MOVEMENT_JOINTS,deadzone=.010,hz=10.0):
    samples=_resample_uniform(frames,hz);total=0.
    for j in joints:
        for (_,a,ga),(_,b,gb) in zip(samples,samples[1:]):
            if ga or gb or j not in a or j not in b:continue
            d=math.dist(a[j],b[j])
            if d>deadzone:total+=d
    return total

def _score_movement_dtw_travel(ref,usr,norm_dtw_cost):
    c=norm_dtw_cost
    r,u=_limb_travel(ref),_limb_travel(usr); q=1 if r<=ACTIVE_DISTANCE else min(1,u/r)
    d=100*math.exp(-3.2*c); quality=min(d,100*q)/100
    return dict(quality=quality,method='dtw_travel_v2',dtwScore=round(d,1),travelScore=round(100*q,1),referenceTravel=round(r,3),practiceTravel=round(u,3),travelRatio=round(q,3),normalizedDtwCost=round(c,4),poseAgreement=max(0,1-c),placementAgreement=q)


def _swap_sides(text):
    return text.replace("left","\x00").replace("right","left").replace("\x00","right")

def _overall(m,t):
    return m if t is None else round(max(0,.8*m+.2*t-max(0,70-t)))


def compare_csv(reference_path, practice_path, sample_hz=10, reference_start=None, reference_end=None, practice_start=None, practice_end=None, include_timing=False):
    for a,b in ((reference_start,reference_end),(practice_start,practice_end)):
        if a is not None or b is not None:
            if a is None or b is None or not (math.isfinite(a) and math.isfinite(b) and 0<=a<b): raise ValueError('Invalid clip boundaries')
    ref=read_pose_csv(reference_path,sample_hz,reference_start=reference_start,reference_end=reference_end)
    usr=read_pose_csv(practice_path,sample_hz,reference_start=practice_start,reference_end=practice_end)
    if min(len(ref),len(usr))<3: raise ValueError('Not enough usable body poses')
    def evaluate(u):
        path,c=_dtw(ref,u); detail=assess(ref,u,c)
        return .5*(1-min(1,c))+.5*detail['quality'],path,c,detail
    direct=evaluate(usr); mu=[_mirror_frame(p) for p in usr]; mirror=evaluate(mu)
    mirrored=mirror[0]>direct[0]+.01
    _,path,mean_error,detail=mirror if mirrored else direct
    if mirrored: usr=mu
    movement=display_score(detail['quality'])
    timing_detail=dict(method='disabled_movement_only',status='disabled',score=None,anchors=[],substeps=[],takeaway=None,reason='Timing scoring is disabled (movement-only evaluation).')
    if include_timing:
        from .anchor_timing import measure_anchor_timing
        ra=read_pose_csv(reference_path,sample_hz,reference_start=reference_start,reference_end=reference_end,smooth_window=0)
        ua=read_pose_csv(practice_path,sample_hz,reference_start=practice_start,reference_end=practice_end,smooth_window=0)
        if mirrored: ua=[_mirror_frame(p) for p in ua]
        timing_detail=measure_anchor_timing(ref,usr,path,pose_error,lambda a,b:pose_error(a,b,angle_tolerance=0,position_tolerance=0),reference_observations=ra,practice_observations=ua)
    timing=timing_detail['score']; overall=_overall(movement,timing)
    from bisect import bisect_left
    times=[p.time for p in ref]; mapping={}
    for i,j in path: mapping.setdefault(i,[]).append(usr[j].time)
    mapped=[median(mapping[i]) for i in range(len(ref))]; mapped[0]=usr[0].time; mapped[-1]=usr[-1].time
    def map_time(t):
        # Algorithm 1 section boundary: the bracketing pair comes from bisect_left.
        right=min(len(times)-1,max(1,bisect_left(times,t))); left=right-1
        alpha=(t-times[left])/(times[right]-times[left])
        return mapped[left]+alpha*(mapped[right]-mapped[left])
    ref_duration = max(0.001, ref[-1].time - ref[0].time)

    from .feedback_events import movement_events,merge_events,timing_events
    steps = []
    annotations=[]
    pieces = min(12, max(3, math.ceil(ref_duration / 1.5)))
    for idx in range(pieces):
        start = ref[0].time + ref_duration * idx / pieces
        end = ref[0].time + ref_duration * (idx + 1) / pieces
        local = [(i, j) for i, j in path
                 if start <= ref[i].time < (end if idx < pieces - 1 else end + 1e-6)]
        if not local:
            continue
        cost = _avg_path_error(ref, usr, local)
        sec_detail = assess([p for p in ref if start<=p.time<=end],[p for p in usr if map_time(start)<=p.time<=map_time(end)],cost)
        movement_local = display_score(sec_detail["quality"])
        measured = [(s, max(0, min(end, s["referenceEnd"])-max(start, s["referenceStart"])))
                    for s in timing_detail["substeps"]] if timing is not None else []
        weight = sum(w for _,w in measured)
        timing_local = (round(100 * math.exp(-sum(w*s["paceLogError"]
                                                 for s,w in measured)/weight)) if weight else None)
        score = _overall(movement_local,timing_local)
        section_events=movement_events(ref,usr,local,sec_detail)
        annotations.extend(section_events)
        correction = " ".join(e["message"] for e in section_events) or _joint_feedback(ref, usr, local)
        if correction:
            message = correction
        elif score >= 80:
            message = "Your position is close to the tutorial here. Keep that same control as you move into the next part."
        else:
            message = ("I can’t identify a consistent position difference from this section’s camera tracking. "
                       "Watch this moment side by side with the tutorial and try again with your whole body in view.")
        # Keep the two timestamps from one actual DTW pair. Independent interval
        # midpoints can show different movements when the dancer's tempo changes.
        worst_i, worst_j = max(local, key=lambda pair: pose_error(ref[pair[0]], usr[pair[1]]))
        steps.append({
            "id": str(idx + 1), "label": f"Section {idx + 1}",
            "start": round(usr[local[0][1]].time, 2),
            "end": round(max(usr[local[0][1]].time, usr[local[-1][1]].time), 2),
            "score": score, "movementScore": movement_local, "timingScore": timing_local, "feedback": _swap_sides(message) if mirrored else message,
            "referenceStart": round(start, 2), "referenceEnd": round(end, 2),
            "worstReferenceTime": round(ref[worst_i].time, 3),
            "worstPracticeTime": round(usr[worst_j].time, 3),
        })
    existing={e["code"] for e in annotations}
    annotations.extend(e for e in movement_events(ref,usr,path,detail) if e["code"] not in existing)
    annotations=merge_events(annotations)+timing_events(timing_detail)
    for i,e in enumerate(annotations):
        e.update(id=f'feedback-{i+1}',referenceBodyPart=e['bodyPart'],referenceJoints=list(e['joints']))
        if mirrored and e['category']!='timing':
            for key in ('bodyPart','message'):e[key]=_swap_sides(e[key])
            e['joints']=[MIRROR_IDS.get(j,j) for j in e['joints']]
    return {
        "overallScore": overall,
        "movementScore": movement,
        "timingScore": timing,
        "tempoRatio": round(timing_detail["paceRatio"], 3) if timing is not None else None,
        "timing": timing_detail,
        "steps": steps,
        "matchedPairs": len(path),
        "referenceSamples": len(ref),
        "practiceSamples": len(usr),
        "mirrored": mirrored,
        "scoringFrames": "all_smoothed",
        "scoringVersion": "2-dtw-travel-vec", "movement": detail,
        "positionScore": round(100*min(detail["poseAgreement"],detail["placementAgreement"])),
        "masteryEligible": timing is not None, "scoreBasis": "movement_only" if timing is None else "movement_and_timing",
        "assessmentStatus": "complete", "assessmentReason": None, "annotations": annotations,
        "review": dict(referenceStart=ref[0].time,referenceEnd=ref[-1].time,practiceStart=usr[0].time,practiceEnd=usr[-1].time),
        "matchLabel": _match_label(overall),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Compare two MediaPipe pose CSV files")
    parser.add_argument("reference")
    parser.add_argument("practice")
    parser.add_argument("--timing", action="store_true")
    args = parser.parse_args()
    print(json.dumps(compare_csv(args.reference, args.practice, include_timing=args.timing), indent=2))
