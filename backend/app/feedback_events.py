"""Structured, deterministic coaching from aligned pose measurements."""
import math
from statistics import median

def movement_events(ref,usr,pairs,detail):
    """Position events; the active dtw_travel_v2 scorer has no limbs map."""
    if detail and detail.get("limbs"):
        raise NotImplementedError("The original optional limb-trajectory feedback branch was not supplied. Use the original feedback_events.py for limb-detail callers.")
    from .dtw_compare import _location,_outward,_height_description
    candidates=[]
    for side,shoulder,elbow,wrist,hip,knee in [('left',11,13,15,23,25),('right',12,14,16,24,26)]:
        for kind,joint,anchor,limb,threshold,measure in (
            ('hand_height',wrist,shoulder,'arm',.22,lambda f:_location(f,wrist,shoulder,1)),
            ('hand_width',wrist,shoulder,'arm',.30,lambda f:_outward(f,wrist,shoulder,side)),
            ('elbow_bend',elbow,shoulder,'arm',15,lambda f:math.degrees(f.angles[side+'_elbow']) if side+'_elbow' in f.angles else None),
            ('knee_height',knee,hip,'leg',.20,lambda f:_location(f,knee,hip,1)),
            ('knee_width',knee,hip,'leg',.23,lambda f:_outward(f,knee,hip,side)),
            ('knee_bend',knee,hip,'leg',15,lambda f:math.degrees(f.angles[side+'_knee']) if side+'_knee' in f.angles else None)):
            obs=[]
            for i,j in pairs:
                target,actual=measure(ref[i]),measure(usr[j])
                if target is not None and actual is not None and math.isfinite(target) and math.isfinite(actual):obs.append((i,j,target,actual))
            if len(obs)<max(3,math.ceil(.55*len(pairs))):continue
            target=median(o[2] for o in obs);actual=median(o[3] for o in obs);delta=actual-target
            if abs(delta)<threshold:continue
            agreeing=[o for o in obs if (o[3]-o[2])*delta>0]
            if len(agreeing)/len(obs)<.70:continue
            i,j,_,_=min(agreeing,key=lambda o:abs(o[3]-o[2]-delta))
            rt,ut=ref[i].time,usr[j].time
            part=kind.split('_')[0]; change=kind.split('_')[1]; label=f'{side} {part}'
            prefix=f'At recording {ut:.2f}s (tutorial {rt:.2f}s): '
            if change=='bend':
                difference='straighter' if delta>0 else 'more bent';action='Bend' if delta>0 else 'Extend'
                msg=f'Your {label} is about {round(abs(delta))}° {difference} than the tutorial (yours {round(actual)}°, tutorial {round(target)}°). {action} your {label} a little more. Pause both clips here, match that {part} angle, then rehearse the entry and exit slowly.'
            elif change=='width':
                difference='farther from' if delta>0 else 'closer to';action=f'Bring your {label} closer to your body' if delta>0 else f'Reach your {label} farther out from your body'
                if kind=='knee_width':
                    action=f'Move your {side} knee a little farther out' if delta<0 else f'Keep your {side} knee closer to your other leg'
                msg=f'Your {label} is about {round(abs(delta)*100)}% of a torso length {difference} your body than the tutorial. {action}. Pause at this moment and match the sideways spacing before adding the next movement.'
            else:
                action=f'{"Raise" if delta>0 else "Lower"} your {label} to match the tutorial height.'
                if kind=='knee_height':
                    action=f'Lift your {side} knee higher to match the tutorial.' if delta>0 else f'Keep your {side} knee lift smaller to match the tutorial.'
                msg=f'Your {label} is {_height_description(actual,part)}; the tutorial has it {_height_description(target,part)}. The vertical gap is about {round(abs(delta)*100)}% of a torso length. {action} Freeze at this moment, match the tutorial {part} height, then repeat into and out of that position slowly.'
            candidates.append(dict(code=f'{side}_{kind}',category='position',bodyPart=f'{side} {limb}',joints=[joint],message=prefix+msg,referenceTime=rt,practiceTime=ut,referenceStart=ref[pairs[0][0]].time,referenceEnd=ref[pairs[-1][0]].time,practiceStart=usr[pairs[0][1]].time,practiceEnd=usr[pairs[-1][1]].time,severity=min(1,abs(delta)/(3*threshold)),evidence=dict(referenceValue=round(target,3),practiceValue=round(actual,3),difference=round(delta,3),units='degrees' if change=='bend' else 'torso lengths',supportFraction=round(len(agreeing)/len(pairs),3))))
    selected=[];used=set()
    for event in sorted(candidates,key=lambda e:e['severity'],reverse=True):
        if event['bodyPart'] in used:continue
        selected.append(event);used.add(event['bodyPart'])
        if len(selected)==5:break
    return selected

def merge_events(events):
    out=[]
    for e in sorted(events,key=lambda e:e['practiceStart']):
        prior=next((p for p in reversed(out) if p['code']==e['code'] and e['referenceStart']-p['referenceEnd']<=.30 and e['practiceStart']-p['practiceEnd']<=.30),None)
        if prior is None:out.append(dict(e));continue
        starts={k:prior[k] for k in ('referenceStart','practiceStart')}
        ends={k:max(prior[k],e[k]) for k in ('referenceEnd','practiceEnd')}
        if e['severity']>prior['severity']:prior.update(e)
        prior.update(starts);prior.update(ends)
    return out

def timing_events(timing):
    if timing.get('status')!='ok':return []
    out=[]
    for s in timing['substeps']:
        if s['classification']=='unresolved' or abs(s['paceLogError'])<.12:continue
        slower=s['durationDifferenceSeconds']>0
        message=f'This movement took {abs(s["durationDifferenceSeconds"]):.1f}s {"longer" if slower else "less"} than the tutorial. Your duration was {s["practiceEnd"]-s["practiceStart"]:.2f}s; the tutorial took {s["referenceEnd"]-s["referenceStart"]:.2f}s. {"Speed up" if slower else "Slow down"} through recording {s["practiceStart"]:.2f}–{s["practiceEnd"]:.2f}s. Loop just this interval at a comfortable speed, matching its start and finish to the tutorial, then bring both clips back to normal speed.'
        out.append(dict(code='pace_slow' if slower else 'pace_fast',category='timing',bodyPart='pace',joints=[],message=message,referenceTime=s['referenceStart'],practiceTime=s['practiceStart'],referenceStart=s['referenceStart'],referenceEnd=s['referenceEnd'],practiceStart=s['practiceStart'],practiceEnd=s['practiceEnd'],severity=min(1,abs(s['paceLogError'])),evidence=dict(durationRatio=s['durationRatio'],units='duration ratio')))
    return out
