"""Timing evidence tests use controlled clocks, existing DTW, and real positions."""
import math
from pathlib import Path

import pytest

from app.anchor_timing import TimingConfig, _Track, _compatible, _interval, measure_anchor_timing
from app.dtw_compare import PoseFrame, _dtw, _make_frame, _select_keyframes, pose_error, read_pose_csv


def motion(clock=lambda t:t, fps=30):
    frames = []
    for k in range(6*fps+1):
        t = k/fps
        points = {11:(-.2,-1),12:(.2,-1),13:(-.4,-.6),14:(.4,-.6),
                  15:(-.5-.4*t,-.3+.3*math.sin(t)),16:(.5+.2*t,-.3),
                  23:(-.2,0),24:(.2,0),25:(-.2,.7),26:(.2,.7),27:(-.2,1.4),28:(.2,1.4)}
        frames.append(_make_frame(clock(t),points))
    return frames


def measure(ref,usr,*,rkeys=None,ukeys=None,dense=True,config=None):
    rk = _select_keyframes(ref) if rkeys is None else rkeys
    uk = _select_keyframes(usr) if ukeys is None else ukeys
    return measure_anchor_timing(rk,uk,_dtw(rk,uk),pose_error,
        lambda a,b:pose_error(a,b,angle_tolerance=0,position_tolerance=0),
        reference_observations=ref if dense else None,
        practice_observations=usr if dense else None,config=config)


def test_same_motion_with_recording_offset():
    result = measure(motion(),motion(clock=lambda t:t+3))
    assert result['status'] == 'ok'
    assert result['score'] >= 98
    assert result['paceRatio'] == pytest.approx(1,abs=.03)
    assert result['takeaway'] is None


def test_similar_nonidentical_poses_at_different_times_are_accepted():
    ref,usr = motion(),[]
    for p in ref:
        points = dict(p.xyz)
        points[15] = (p.xyz[15][0]+.05,p.xyz[15][1]+.04)
        points[16] = (p.xyz[16][0]-.03,p.xyz[16][1]+.02)
        usr.append(_make_frame(5+1.3*p.time,points))
    result = measure(ref,usr)
    assert result['status'] == 'ok'
    assert result['paceRatio'] == pytest.approx(1.3,abs=.08)
    assert all(a['practiceTime']-a['referenceTime'] > 4 for a in result['anchors'])
    rposes,uposes = {p.time:p for p in ref},{p.time:p for p in usr}
    assert all(rposes[a['referenceTime']].xyz != uposes[a['practiceTime']].xyz
               for a in result['anchors'])
    for span in result['substeps']:
        assert span['durationDifferenceSeconds'] == pytest.approx(
            (span['practiceEnd']-span['practiceStart'])-(span['referenceEnd']-span['referenceStart']))


@pytest.mark.parametrize('ratio',[.75,1.4])
def test_uniform_pace_uses_original_clocks(ratio):
    result = measure(motion(),motion(clock=lambda t:2+ratio*t))
    assert result['status'] == 'ok'
    assert result['paceRatio'] == pytest.approx(ratio,abs=.05)
    assert result['score'] < 100
    assert result['takeaway']['scope'] == 'overall'
    for span in result['substeps']:
        if span['classification'] == 'longer':
            assert span['extraTimeRange'][0] > .10
        if span['classification'] == 'shorter':
            assert span['extraTimeRange'][1] < -.10


def test_local_slowdown_is_not_described_as_whole_step():
    def clock(t):
        return t if t <= 2 else 2+1.8*(t-2) if t <= 4 else t+1.6
    result = measure(motion(),motion(clock=clock))
    assert result['status'] == 'ok'
    assert any(s['classification'] == 'longer' for s in result['substeps'])
    assert result['takeaway'] is None or result['takeaway']['scope'] == 'local'


def test_independent_irregular_keyframe_selections():
    ref,usr = motion(fps=30),motion(fps=60)
    rk = [ref[k] for k in (0,9,22,34,49,63,79,95,114,133,150,169,180)]
    uk = [usr[k] for k in (0,21,39,72,102,129,159,193,221,260,299,331,360)]
    result = measure(ref,usr,rkeys=rk,ukeys=uk)
    assert result['status'] == 'ok'
    assert result['score'] >= 95
    assert result['paceRatio'] == pytest.approx(1,abs=.05)
    assert result['takeaway'] is None


def test_sparse_observations_do_not_claim_precise_timing():
    ref,usr = motion()[::30],motion()[::30]
    result = measure(ref,usr,dense=False,rkeys=ref,ukeys=usr)
    assert result['status'] == 'unavailable'
    assert result['score'] is None


def short_motion():
    ref = []
    for p in motion():
        if p.time > 1.134:
            break
        points = dict(p.xyz)
        for joint in (15,16):
            points[joint] = (points[joint][0]*3,points[joint][1])
        ref.append(_make_frame(p.time,points))
    return ref


def test_short_step_searches_dense_frames_between_three_scoring_keyframes():
    ref = short_motion()
    usr = [PoseFrame(.5+1.2*p.time,p.xyz,p.angles) for p in ref]
    assert len(_select_keyframes(ref)) == 3
    result = measure(ref,usr)
    assert result['status'] == 'ok'
    keys = {p.time for p in _select_keyframes(ref)}
    assert any(a['referenceTime'] not in keys for a in result['anchors'])


def test_unrelated_preparation_and_recovery_do_not_dilute_step_coverage():
    ref = short_motion()
    usr = [PoseFrame(.5+1.2*p.time,p.xyz,p.angles) for p in ref]
    padded = [_make_frame(k/30,{j:(xy[0]+2+k*.02,xy[1]) for j,xy in usr[0].xyz.items()})
              for k in range(15)]
    padded.extend(usr)
    padded.extend(_make_frame(usr[-1].time+k/30,{j:(xy[0]+2+k*.02,xy[1])
                         for j,xy in usr[-1].xyz.items()}) for k in range(1,16))
    result = measure(ref,padded)
    assert result['status'] == 'ok'
    assert result['matchedCoverage'] >= .60
    assert result['practiceRecordingCoverage'] < .60


def test_minor_joint_direction_noise_does_not_veto_major_movement():
    first = {j:(0,0) for j in (11,12,13,14,15,16,23,24,25,26,27,28)}
    first[15],first[27] = (1,0),(.03,0)
    second = {**first,27:(-.03,0)}
    assert _compatible([first,first],[second,second],TimingConfig())
    opposite = {**second,15:(-1,0)}
    assert not _compatible([first,first],[opposite,opposite],TimingConfig())


def test_long_static_hold_does_not_supply_anchors():
    sample = motion()[0]
    still = [PoseFrame(k/30,sample.xyz,sample.angles) for k in range(181)]
    result = measure(still,still,rkeys=still[::15],ukeys=still[::15])
    assert result['status'] == 'unavailable'
    assert result['anchors'] == []


def test_hold_inside_a_movement_does_not_create_precise_internal_anchors():
    held = []
    for p in motion():
        held.append(_make_frame(p.time if p.time <= 2 else p.time+2,p.xyz))
        if p.time == 2:
            held.extend(_make_frame(2+k/30,p.xyz) for k in range(1,61))
    result = measure(held,held)
    assert result['status'] == 'ok'
    assert not any(2.25 < a['referenceTime'] < 3.75 for a in result['anchors'])


def test_repeated_occurrences_inside_alignment_corridor_are_rejected():
    ref,usr = [],[]
    base = motion()[0].xyz
    for k in range(181):
        t = k/30
        points = {**base,15:(-.5-.6*(1-math.cos(2*math.pi*t/.8)),-.3)}
        ref.append(_make_frame(t,points))
        usr.append(_make_frame(t+2,points))
    result = measure(ref,usr,rkeys=ref[::27],ukeys=usr[::27])
    assert result['rejectedCandidates']['competingOccurrence'] > 0
    assert result['status'] == 'unavailable'
    assert result['takeaway'] is None


def test_two_anchors_only_describe_their_measured_span():
    ref,usr = motion(),motion(clock=lambda t:2+1.4*t)
    rk,uk = [ref[30],ref[150]],[usr[30],usr[150]]
    result = measure_anchor_timing(rk,uk,[(0,0),(1,1)],pose_error,
        lambda a,b:pose_error(a,b,angle_tolerance=0,position_tolerance=0),
        reference_observations=ref,practice_observations=usr,
        config=TimingConfig(expand_dense_candidates=False))
    assert len(result['anchors']) == 2
    assert result['takeaway']['scope'] == 'span'
    assert result['takeaway']['referenceStart'] == result['anchors'][0]['referenceTime']
    assert result['takeaway']['referenceEnd'] == result['anchors'][-1]['referenceTime']


def test_opposite_direction_at_same_pose_fails_context():
    ref = motion()
    usr = [_make_frame(p.time,ref[-1-i].xyz) for i,p in enumerate(ref)]
    config = TimingConfig()
    a,b = _Track(ref,config),_Track(usr,config)
    assert not _compatible(a.contexts[90],b.contexts[90],config)


def test_idle_padding_is_not_timing_evidence():
    ref,usr = motion(),motion(clock=lambda t:t+3)
    padding = [PoseFrame(k/30,usr[0].xyz,usr[0].angles) for k in range(90)]
    tail = [PoseFrame(9+k/30,usr[-1].xyz,usr[-1].angles) for k in range(1,61)]
    result = measure(ref,padding+usr+tail)
    assert result['status'] == 'ok'
    assert result['score'] >= 95
    assert result['takeaway'] is None


def test_gap_inside_measured_span_is_not_extra_time():
    ref = motion()
    usr = [p for p in motion() if not 2 < p.time < 3]
    result = measure(ref,usr)
    assert result['status'] == 'unavailable'
    assert result['takeaway'] is None


def test_interval_uncertainty_can_prevent_directional_claim():
    a = {'referenceTime':1,'practiceTime':2,'referenceRange':[.95,1.05],'practiceRange':[1.95,2.05]}
    b = {'referenceTime':3,'practiceTime':4.15,'referenceRange':[2.95,3.05],'practiceRange':[4.10,4.20]}
    span = _interval(a,b,TimingConfig())
    assert span['durationDifferenceSeconds'] == pytest.approx(.15)
    assert span['extraTimeRange'][0] < 0 < span['extraTimeRange'][1]
    assert span['classification'] == 'unresolved'


def test_all_anchor_times_and_ranges_use_real_observations():
    ref,usr = motion(),motion(clock=lambda t:2+1.4*t)
    result = measure(ref,usr)
    assert len(result['anchors']) >= 2
    for anchor in result['anchors']:
        assert anchor['referenceTime'] in {p.time for p in ref}
        assert anchor['practiceTime'] in {p.time for p in usr}
        for key in ('reference','practice'):
            lo,hi = anchor[key+'Range']
            assert lo <= anchor[key+'Time'] <= hi
            assert hi-lo <= TimingConfig().max_ambiguity_seconds


def test_existing_csv_with_different_selections_is_equal_or_explicitly_insufficient():
    path = Path(__file__).resolve().parents[1]/'output'/'reze_pose_data.csv'
    if not path.is_file():
        pytest.skip('local extracted CSV unavailable')
    ref = read_pose_csv(path,reference_start=0,reference_end=6,keyframes=False)
    usr = [PoseFrame(2+p.time,p.xyz,p.angles) for p in ref]
    result = measure(ref,usr,rkeys=ref[::9],ukeys=usr[::13])
    if result['status'] == 'ok':
        assert result['score'] >= 95
        assert result['paceRatio'] == pytest.approx(1,abs=.06)
    else:
        assert result['score'] is None and result['reason']
