"""Directed phase crossings from raw observations; no movement DTW changes."""
import math
from statistics import median
JOINTS=(13,14,15,16,25,26,27,28)
SEGMENTS=((11,13),(13,15),(12,14),(14,16),(23,25),(25,27),(24,26),(26,28),(23,11),(24,12),(11,12),(23,24))
def track(frames,j): return [(p.time,p.xyz[j]) for p in frames if j in p.xyz]
def valid(t,f,ratio,config):
    return len(t)>=max(5,ratio*len(f)) and t[0][0]-f[0].time<=.10 and f[-1].time-t[-1][0]<=.10 and all(b[0]-a[0]<=config.max_sampling_gap_seconds for a,b in zip(t,t[1:]))
def span(t): return max(v for _,v in t)-min(v for _,v in t)
ACTIVE=math.radians(35)
MIN_ATTEMPT=math.radians(15)
LEVELS=(.10,.35,.65,.90)
def _events(samples, span):
    lo=min(v for _,v in samples); out=[]
    if not span:return out
    for level in LEVELS:
        threshold=lo+level*span; margin=.025*span; side=0; crossing=None
        for (t0,v0),(t1,v1) in zip(samples,samples[1:]):
            if not side and abs(v0-threshold)>margin:side=1 if v0>threshold else -1
            if not side:continue
            if (v0<threshold<=v1 and side==-1) or (v0>threshold>=v1 and side==1):crossing=(t0,t1)
            if crossing is not None and side*(v1-threshold)<-margin:
                out.append((level,side,*crossing));side=-side;crossing=None
    return sorted(out,key=lambda e:e[2:])
def paired(a,b):
    x,y=_events(a,span(a)),_events(b,span(b))
    if len(x)<3 or [v[:2] for v in x]!=[v[:2] for v in y]:return None
    return [(u[2],u[3],v[2],v[3]) for u,v in zip(x,y)]
def merge_crossings(events):
    anchors=[]
    for a,b,c,d in sorted(set(events)):
        r,u=(a+b)/2,(c+d)/2
        if anchors:
            dr,du=r-anchors[-1]['referenceTime'],u-anchors[-1]['practiceTime']
            if min(dr,du)<=.05:
                if min(dr,du)<-.05 or max(dr,du)>.10:return None
                continue
        anchors.append(dict(referenceTime=r,practiceTime=u,referenceRange=[a,b],practiceRange=[c,d]))
    return anchors or None
def translated_curve_anchors(ref,usr,config):
    if not any(j in ref[0].xyz and j in usr[0].xyz and math.dist(ref[0].xyz[j],usr[0].xyz[j])>.1 for j in JOINTS):return None
    events=[];active=False
    for j in JOINTS+(11,12,23,24):
        a,b=track(ref,j),track(usr,j)
        if not valid(a,ref,.95,config) or not valid(b,usr,.95,config):return None
        offset=math.dist(a[0][1],b[0][1]); a=[(t,(v[0]-a[0][1][0],v[1]-a[0][1][1])) for t,v in a]; b=[(t,(v[0]-b[0][1][0],v[1]-b[0][1][1])) for t,v in b]; count=0; ad,bd=dict(a),dict(b)
        for axis in (0,1):
            x=[(t,v[axis]) for t,v in a];y=[(t,v[axis]) for t,v in b];sx,sy=span(x),span(y)
            if max(sx,sy)<.12:continue
            if min(sx,sy)<.12 or abs(sx-sy)>.05:return None
            pairs=paired(x,y)
            if not pairs or any(math.dist(ad[r],bd[u])>.09 for r,_,u,_ in pairs):return None
            events+=pairs;count+=1
        if j in JOINTS and offset>.10 and count==2:active=True
    return merge_crossings(events) if active else None
def _angles(frames,seg,config):
    out=[]; last=None;unwrapped=0
    for p in frames:
        if not all(j in p.xyz for j in seg):continue
        a,b=(p.xyz[j] for j in seg); x,y=b[0]-a[0],b[1]-a[1]
        if math.hypot(x,y)<.12:continue
        raw=math.atan2(y,x);unwrapped=raw if last is None else unwrapped+math.remainder(raw-last,2*math.pi);last=raw;out.append((p.time,unwrapped))
    if not valid(out,frames,.90,config):return None
    return [(t,median(v for _,v in out[max(0,i-1):i+2])) for i,(t,_) in enumerate(out)]
def reduced_range_anchors(ref,usr,config):
    events=[]
    for seg in SEGMENTS:
        a,b=_angles(ref,seg,config),_angles(usr,seg,config)
        if a is None:return None
        sa=span(a)
        if b is None:
            if sa<ACTIVE:continue
            return None
        sb=span(b)
        if max(sa,sb)<ACTIVE:continue
        if sa<ACTIVE or sb<MIN_ATTEMPT or not .30<=sb/sa<=1.25 or abs(math.remainder(a[0][1]-b[0][1],2*math.pi))>.45:return None
        pairs=paired(a,b)
        if not pairs:return None
        events+=pairs
    return merge_crossings(events)
def linear_range_anchors(ref,usr,config):
    events=[]
    for j in JOINTS:
        a,b=track(ref,j),track(usr,j)
        if len(a)<max(5,.90*len(ref)):return None
        origin=a[0][1]; far=max((v for _,v in a),key=lambda v:math.dist(v,origin));d=math.dist(far,origin)
        if d<.16:
            if b and max(math.dist(v,b[0][1]) for _,v in b)>.22:return None
            continue
        if not valid(a,ref,.90,config) or not valid(b,usr,.90,config):return None
        ux,uy=(far[0]-origin[0])/d,(far[1]-origin[1])/d
        def project(t):
            x0,y0=t[0][1];out=[]
            for time,(x,y) in t:
                x-=x0;y-=y0
                if abs(x*uy-y*ux)>.08:return None
                out.append((time,x*ux+y*uy))
            return out
        x,y=project(a),project(b)
        if not x or not y or min(span(x),span(y))<.10 or not .30<=span(y)/span(x)<=1.25:return None
        pairs=paired(x,y)
        if not pairs:return None
        events+=pairs
    return merge_crossings(events)
DETECTORS=(("translated_curve_anchors",translated_curve_anchors),("angular_phase_anchors",reduced_range_anchors),("linear_phase_anchors",linear_range_anchors))
