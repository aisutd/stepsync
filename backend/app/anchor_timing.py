"""Post-DTW timing: directional pose anchors with explicit timestamp ambiguity.

No new alignment, interpolation, inferred timestamps, or generated features.
Ranges are sampling/matching heuristics, not statistical confidence intervals.
"""

from bisect import bisect_left, bisect_right
from dataclasses import asdict, dataclass, replace
import math
from statistics import median


@dataclass(frozen=True)
class TimingConfig:
    max_pose_error: float = .12  # existing dimensionless pose-error scale
    near_best_tolerance: float = .001  # same scale, with dead bands disabled
    context_seconds: float = .20
    movement_floor: float = .015  # torso lengths, displacement not speed
    min_direction_cosine: float = .30
    min_direction_agreement: float = .70  # displacement-weighted moving-joint support
    max_sampling_gap_seconds: float = .30
    max_ambiguity_seconds: float = .35  # full expanded width, per timeline
    min_interval_seconds: float = .20  # uncertainty bounds still govern whether it is measurable
    max_relative_interval_uncertainty: float = .50  # extra-time range width / reference duration
    meaningful_difference_seconds: float = .10
    min_scored_coverage: float = .60  # measured reference duration / tutorial movement span
    consistent_log_ratio_spread: float = .15
    expand_dense_candidates: bool = True

    def __post_init__(self):
        positive = ('max_pose_error','near_best_tolerance','context_seconds','movement_floor',
                    'max_sampling_gap_seconds','max_ambiguity_seconds','min_interval_seconds',
                    'max_relative_interval_uncertainty','meaningful_difference_seconds',
                    'consistent_log_ratio_spread')
        if any(not math.isfinite(getattr(self,k)) or getattr(self,k) <= 0 for k in positive):
            raise ValueError('Timing tolerances must be finite and positive.')
        if (not -1 <= self.min_direction_cosine <= 1 or not 0 < self.min_scored_coverage <= 1
                or not 0 < self.min_direction_agreement <= 1):
            raise ValueError('Invalid timing direction or coverage threshold.')


class _Track:
    def __init__(self, frames, config):
        self.frames = frames
        self.times = [p.time for p in frames]
        self.config = config
        self.indices = {t:i for i,t in enumerate(self.times)}
        self.contexts = [self._context(i) for i in range(len(frames))]
    def _context(self, i):
        c, times = self.config, self.times
        lo = max(0, bisect_right(times, times[i]-c.context_seconds)-1)
        hi = min(len(times)-1, bisect_left(times, times[i]+c.context_seconds))
        # Endpoints and gaps do not provide two-sided movement evidence.
        if lo == i or hi == i or any(times[k+1]-times[k] > c.max_sampling_gap_seconds
                                    for k in range(lo,hi)):
            return None
        a,p,b = self.frames[lo],self.frames[i],self.frames[hi]
        joints = a.xyz.keys() & p.xyz.keys() & b.xyz.keys()
        if len(joints) < 6:
            return None
        return [{j:tuple(y-x for x,y in zip(first.xyz[j],last.xyz[j])) for j in joints}
                for first,last in ((a,p),(p,b))]


class _Occurrences:
    """Count same-pose gestures on one raw track, with independent caching per attempt."""
    def __init__(self,track,config):
        self.frames=frames=track.frames
        self.contexts=track.contexts
        self.indices=track.indices
        self.config=config
        options=[]
        for j in (13,14,15,16,25,26,27,28):
            for axis in (0,1):
                vals=[p.xyz[j][axis] for p in frames if j in p.xyz]
                if vals and len(vals)>=.90*len(frames):options.append((max(vals)-min(vals),j,axis))
        self.occurrence_index=None
        self.occurrence_cache={}
        if options:
            _,j,axis=max(options)
            self.occurrence_index=(j,axis,sorted((p.xyz[j][axis],i) for i,p in enumerate(frames) if j in p.xyz))

    def count(self,i):
        if not isinstance(i,int): i=self.indices.get(i.time)
        if i is None:return 1
        if i in self.occurrence_cache:return self.occurrence_cache[i]
        p=self.frames[i];ctx=self.contexts[i];index=self.occurrence_index
        if not index or ctx is None or index[0] not in p.xyz:return 1
        j,axis,values=index;v=p.xyz[j][axis];matches=[p.time]
        for _,k in values[bisect_left(values,(v-.045,-1)):bisect_right(values,(v+.045,len(self.frames)))]:
            q=self.frames[k];other=self.contexts[k]
            if abs(q.time-p.time)<self.config.max_ambiguity_seconds or other is None:continue
            shared=p.xyz.keys()&q.xyz.keys()
            if len(shared)<8 or max(math.dist(p.xyz[j],q.xyz[j]) for j in shared)>.045:continue
            if any(_compatible([a],[b],self.config) for a,b in zip(ctx,other)):matches.append(q.time)
        matches.sort();count=1+sum(b-a>self.config.max_ambiguity_seconds for a,b in zip(matches,matches[1:]))
        self.occurrence_cache[i]=count
        return count



def _compatible(a, b, config):
    if a is None or b is None:
        return False
    moving = 0
    for before,after in zip(a,b):
        shared = before.keys() & after.keys()
        if len(shared) < 6:
            return False
        supported = total = 0
        for joint in shared:
            u,v = before[joint],after[joint]
            nu,nv = math.hypot(*u),math.hypot(*v)
            if max(nu,nv) < config.movement_floor:
                continue
            if min(nu,nv) < config.movement_floor:
                # A small displacement is uncertain direction evidence, not
                # proof of a different pace or opposite movement.
                if max(nu,nv) > 3*config.movement_floor:
                    total += max(nu,nv)
                continue
            moving += 1
            weight = math.sqrt(nu*nv)
            total += weight
            if sum(x*y for x,y in zip(u,v))/(nu*nv) >= config.min_direction_cosine:
                supported += weight
        if total and supported/total < config.min_direction_agreement:
            return False
    return moving > 0


def _plausible_range(fixed, other, fi, center, distance, precision, config, *, refine=False):
    """Inspect contiguous off-path observations in both directions."""
    cache = {}

    def quality(k):
        if k not in cache:
            a,b = fixed.frames[fi],other.frames[k]
            cache[k] = (distance(a,b),precision(a,b)) if _compatible(
                fixed.contexts[fi],other.contexts[k],config) else (math.inf,math.inf)
        return cache[k]

    if quality(center)[0] > config.max_pose_error:
        return None
    lo = hi = center
    while lo > 0 and other.times[lo]-other.times[lo-1] <= config.max_sampling_gap_seconds and quality(lo-1)[0] <= config.max_pose_error:
        lo -= 1
    while hi+1 < len(other.times) and other.times[hi+1]-other.times[hi] <= config.max_sampling_gap_seconds and quality(hi+1)[0] <= config.max_pose_error:
        hi += 1
    best = min(range(lo,hi+1),key=lambda k:(quality(k)[1],abs(other.times[k]-other.times[center])))
    limit = quality(best)[1]+config.near_best_tolerance
    if refine:
        center = best  # still an actual extracted frame, never an interpolated time
    if quality(center)[1] > limit:
        return None
    low = high = center
    while low > lo and quality(low-1)[1] <= limit:
        low -= 1
    while high < hi and quality(high+1)[1] <= limit:
        high += 1
    if ((low and other.times[low]-other.times[low-1] > config.max_sampling_gap_seconds)
            or (high+1 < len(other.times) and other.times[high+1]-other.times[high] > config.max_sampling_gap_seconds)):
        return None
    lower = (other.times[low-1]+other.times[low])/2 if low else other.times[low]
    upper = (other.times[high]+other.times[high+1])/2 if high+1 < len(other.times) else other.times[high]
    if upper-lower > config.max_ambiguity_seconds:
        return None
    return {"time":other.times[center],"low":lower,"high":upper,
            "index":center,"precision":quality(center)[1]}


def _interval(a,b,config):
    r,u = b['referenceTime']-a['referenceTime'],b['practiceTime']-a['practiceTime']
    rl,rh = b['referenceRange'][0]-a['referenceRange'][1],b['referenceRange'][1]-a['referenceRange'][0]
    ul,uh = b['practiceRange'][0]-a['practiceRange'][1],b['practiceRange'][1]-a['practiceRange'][0]
    if min(rl,ul) <= 0 or min(r,u) < config.min_interval_seconds:
        return None
    low,high = ul-rh,uh-rl
    if (high-low)/r > config.max_relative_interval_uncertainty:
        return None
    classification = ('longer' if low > config.meaningful_difference_seconds
                      else 'shorter' if high < -config.meaningful_difference_seconds else 'unresolved')
    ratio_low,ratio_high = ul/rh,uh/rl
    # Score only duration discrepancy supported throughout the plausible range.
    supported_ratio = ratio_low if ratio_low > 1 else ratio_high if ratio_high < 1 else 1
    return {"referenceStart":a['referenceTime'],"referenceEnd":b['referenceTime'],
            "practiceStart":a['practiceTime'],"practiceEnd":b['practiceTime'],
            "referenceStartRange":a['referenceRange'],"referenceEndRange":b['referenceRange'],
            "practiceStartRange":a['practiceRange'],"practiceEndRange":b['practiceRange'],
            "referenceDuration":r,"practiceDuration":u,
            "referenceDurationRange":[rl,rh],"practiceDurationRange":[ul,uh],
            "durationDifferenceSeconds":u-r,"extraTimeRange":[low,high],
            "durationRatio":u/r,"durationRatioRange":[ratio_low,ratio_high],
            "classification":classification,"kind":"movement",
            "score":round(100*min(u/r,r/u)),
            "paceLogError":abs(math.log(u/r)),
            "supportedLogError":abs(math.log(supported_ratio))}


def _takeaway(intervals,overall,config):
    logs = [math.log(s['durationRatio']) for s in intervals]
    consistent = max(logs)-min(logs) <= config.consistent_log_ratio_spread
    chosen,scope = None,None
    if consistent and len(intervals) >= 2 and overall['classification'] != 'unresolved':
        chosen,scope = overall,'overall'
    elif len(intervals) == 1 and overall['classification'] != 'unresolved':
        chosen,scope = overall,'span'
    elif len(intervals) > 1:
        for s in sorted(intervals,key=lambda item:abs(math.log(item['durationRatio'])-median(logs)),reverse=True):
            other = [o for o in intervals if o is not s]
            lo,hi = s['durationRatioRange']
            distinct = lo > max(o['durationRatioRange'][1] for o in other) or hi < min(o['durationRatioRange'][0] for o in other)
            if distinct and s['classification'] != 'unresolved':
                chosen,scope = s,'local'
                break
    if chosen is None:
        return None
    amount = abs(chosen['durationDifferenceSeconds'])
    word = 'longer' if chosen['classification'] == 'longer' else 'less time'
    text = (f"This measured span took about {amount:.1f} seconds longer than the tutorial." if word == 'longer'
            else f"This measured span took about {amount:.1f} seconds less than the tutorial.")
    return {"text":text,"scope":scope,**{k:chosen[k] for k in (
        'referenceStart','referenceEnd','practiceStart','practiceEnd','extraTimeRange',
        'referenceStartRange','referenceEndRange','practiceStartRange','practiceEndRange')}}


def _measure_anchor_timing_once(ref,usr,path,pose_distance,precision_distance,*,
                          reference_observations=None,practice_observations=None,config=None):
    """Reuse the chosen DTW path; optional dense CSV frames refine its proposals.

    `pose_distance` gates match quality; `precision_distance` is the same metric
    without movement-score dead bands, to avoid artificial zero-error plateaus.
    """
    config = config or TimingConfig()
    result = {"method":"dtw_anchors_v2","status":"unavailable","score":None,
              "anchors":[],"substeps":[],"takeaway":None,"config":asdict(config)}
    rframes = ref if reference_observations is None else reference_observations
    uframes = usr if practice_observations is None else practice_observations
    for frames in (rframes,uframes):
        if len(frames) < 3 or any(not math.isfinite(p.time) for p in frames) or any(b.time <= a.time for a,b in zip(frames,frames[1:])):
            return {**result,"reason":"Timing requires ordered, finite original timestamps."}
    rt,ut = _Track(rframes,config),_Track(uframes,config)
    by_ref,by_usr = {},{}
    for i,j in path:
        by_ref.setdefault(i,[]).append(j)
        by_usr.setdefault(j,[]).append(i)
    # Sparse movement keyframes only propose a corridor. Search original dense
    # observations inside it, without a second DTW or an equal-time assumption.
    proposals = {(rt.indices[ref[i].time],ut.indices[usr[j].time],i,j) for i,j in path
                 if ref[i].time in rt.indices and usr[j].time in ut.indices}
    if config.expand_dense_candidates and reference_observations is not None and practice_observations is not None:
        key_times = [p.time for p in ref]
        for ri,rframe in enumerate(rframes):
            right = min(len(ref)-1,bisect_left(key_times,rframe.time))
            left = max(0,right-1)
            keys = range(max(0,left-1),min(len(ref),right+2))
            js = [j for i in keys for j in by_ref.get(i,[])]
            if not js or rt.contexts[ri] is None:
                continue
            low,high = ut.indices[usr[min(js)].time],ut.indices[usr[max(js)].time]
            matches = [k for k in range(low,high+1)
                       if _compatible(rt.contexts[ri],ut.contexts[k],config)
                       and pose_distance(rframe,uframes[k]) <= config.max_pose_error]
            if matches:
                uj = min(matches,key=lambda k:precision_distance(rframe,uframes[k]))
                seed_i = min((left,right),key=lambda i:abs(ref[i].time-rframe.time))
                seed_j = min(js,key=lambda j:abs(usr[j].time-uframes[uj].time))
                proposals.add((ri,uj,seed_i,seed_j))
    candidates = []
    rejected = {"qualityOrAmbiguity":0,"competingOccurrence":0,"unbalancedOccurrences":0}
    for ri,uj,i,j in sorted(proposals):
        urange = _plausible_range(rt,ut,ri,uj,pose_distance,precision_distance,config,refine=True)
        rrange = (_plausible_range(ut,rt,urange['index'],ri,pose_distance,precision_distance,config)
                  if urange else None)
        if rrange is None:
            rejected['qualityOrAmbiguity'] += 1
            continue
        # Repeated matches inside the surrounding path corridor are ambiguous.
        # An occurrence outside those ordered neighboring matches is resolved
        # by the existing alignment, not by nearest timestamp or ordinal labels.
        ambiguous = False
        for fixed,other,fi,bounds,seq,idx,groups in (
            (rt,ut,ri,urange,usr,i,by_ref),
            (ut,rt,urange['index'],rrange,ref,j,by_usr),
        ):
            neighbors = [k for k in groups if abs(k-idx) <= 2 and k != idx]
            if not neighbors:
                corridor = (0,len(other.frames)-1)
            else:
                js = [v for k in neighbors for v in groups[k]]
                corridor = (other.indices[seq[min(js)].time],other.indices[seq[max(js)].time])
            for k in range(corridor[0],corridor[1]+1):
                if bounds['low'] <= other.times[k] <= bounds['high']:
                    continue
                if (_compatible(fixed.contexts[fi],other.contexts[k],config)
                        and pose_distance(fixed.frames[fi],other.frames[k]) <= config.max_pose_error
                        and precision_distance(fixed.frames[fi],other.frames[k]) <= bounds['precision']+config.near_best_tolerance):
                    ambiguous = True
                    break
        if ambiguous:
            rejected['competingOccurrence'] += 1
            continue
        candidates.append({"referenceTime":rrange['time'],"practiceTime":urange['time'],
                           "referenceRange":[rrange['low'],rrange['high']],
                           "practiceRange":[urange['low'],urange['high']],
                           "poseError":pose_distance(rt.frames[ri],ut.frames[urange['index']])})
    selected = []
    ref_occurrences,usr_occurrences=_Occurrences(rt,config),_Occurrences(ut,config)
    for a in sorted(candidates,key=lambda a:(a['referenceRange'][1]-a['referenceRange'][0]+a['practiceRange'][1]-a['practiceRange'][0],a['poseError'])):
        if any((a['referenceTime']-b['referenceTime'])*(a['practiceTime']-b['practiceTime']) <= 0
               or max(a['referenceRange'][0],b['referenceRange'][0]) <= min(a['referenceRange'][1],b['referenceRange'][1])
               or max(a['practiceRange'][0],b['practiceRange'][0]) <= min(a['practiceRange'][1],b['practiceRange'][1]) for b in selected):
            continue
        if ref_occurrences.count(rt.indices[a["referenceTime"]]) != usr_occurrences.count(ut.indices[a["practiceTime"]]):
            rejected["unbalancedOccurrences"] += 1
            continue
        selected.append(a)
    selected.sort(key=lambda a:a['referenceTime'])
    result.update(anchors=selected,rejectedCandidates=rejected)
    if rejected["unbalancedOccurrences"]:
        result["occurrenceWarning"] = "Similar gestures occurred a different number of times near these poses. Timing uses the remaining anchors."
    return _score_anchors(selected,rt,ut,config,result)

def _score_anchors(selected,rt,ut,config,result):
    if len(selected) < 2:
        return {**result,"reason":"Not enough distinct corresponding movements could be located precisely in both videos."}
    intervals = []
    a = selected[0]
    for b in selected[1:]:
        interval = _interval(a,b,config)
        if interval is not None:
            intervals.append(interval)
            a = b
    overall = _interval(selected[0],selected[-1],config)
    if not intervals or overall is None:
        return {**result,"reason":"Matched timestamps are too close or too ambiguous to measure an interval."}
    # Unknown frames are not evidence of a pause or a timing difference.
    for track,start,end in ((rt,overall['referenceStart'],overall['referenceEnd']),
                            (ut,overall['practiceStart'],overall['practiceEnd'])):
        if any(b.time-a.time > config.max_sampling_gap_seconds for a,b in zip(track.frames,track.frames[1:]) if a.time<end and b.time>start):
            return {**result,"reason":"Tracking is interrupted inside the measured movement."}
    result.update(substeps=intervals,overall=overall,takeaway=_takeaway(intervals,overall,config))
    # Coverage uses observed moving context, excluding idle padding. No QoM
    # segmentation or independently matched boundaries are required for timing.
    spans = []
    for track in (rt,ut):
        moving = [t for t,c in zip(track.times,track.contexts) if c and any(
            math.hypot(*v) >= config.movement_floor for side in c for v in side.values())]
        spans.append(moving[-1]-moving[0] if len(moving)>1 else math.inf)
    # The tutorial defines the assessed step. Preparation/recovery movements in
    # the recording must not dilute coverage of that step or force its timing to
    # cover the entire recording. Keep recording coverage as diagnostics only.
    measured_reference = sum(s['referenceDuration'] for s in intervals)
    coverage = min(1,measured_reference/spans[0])
    result['practiceRecordingCoverage'] = min(1,overall['practiceDuration']/spans[1])
    result['matchedCoverage'] = coverage
    if coverage < config.min_scored_coverage:
        return {**result,"reason":f"Timing was measured across {coverage:.0%} of the tutorial movement span; at least {config.min_scored_coverage:.0%} is needed for a timing score."}
    duration = sum(s['referenceDuration'] for s in intervals)
    error = sum(s['referenceDuration']*s['paceLogError'] for s in intervals)/duration
    return {**result,"status":"ok","score":round(100*math.exp(-error)),
            "paceRatio":overall['durationRatio']}


def measure_anchor_timing(ref,usr,path,pose_distance,precision_distance,*,
                          reference_observations=None,practice_observations=None,config=None, retry_enabled=True):
    """Retry low-coverage general anchors once; retain the original on failure."""
    config = config or TimingConfig()
    kwargs = dict(reference_observations=reference_observations,
                  practice_observations=practice_observations)
    args = (ref,usr,path,pose_distance,precision_distance)
    from .phase_timing import DETECTORS
    rframes=ref if reference_observations is None else reference_observations
    uframes=usr if practice_observations is None else practice_observations
    if all(isinstance(f,(list,tuple)) and len(f)>=3 and all(math.isfinite(p.time) for p in f) and all(b.time>a.time for a,b in zip(f,f[1:])) for f in (rframes,uframes)):
        rt,ut=_Track(rframes,config),_Track(uframes,config)
        for method,detector in DETECTORS:
            anchors=detector(rframes,uframes,config)
            if anchors:
                phase=_score_anchors(anchors,rt,ut,config,dict(method=method,status='unavailable',score=None,anchors=anchors,substeps=[],takeaway=None,config=asdict(config)))
                if phase.get('status')=='ok':return phase
    original = _measure_anchor_timing_once(*args,config=config,**kwargs)
    if isinstance(original.get('score'), (int,float)):
        return original
    coverage = original.get('matchedCoverage')
    if (retry_enabled and original.get('method') == 'dtw_anchors_v2'
            and original.get('status') == 'unavailable'
            and isinstance(coverage,(int,float)) and not isinstance(coverage,bool) and math.isfinite(coverage)
            and coverage < .60 and config.max_pose_error == .12
            and config.min_scored_coverage == .60):
        retry = _measure_anchor_timing_once(*args,config=replace(config,max_pose_error=.135),**kwargs)
        if isinstance(retry.get('score'),(int,float)):
            return retry
    return original
