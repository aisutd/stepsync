"""Controlled motion trajectories test known timing, not expected score constants."""
import math
from pathlib import Path

import pytest

from app.dtw_compare import PoseFrame, _make_frame, read_pose_csv
from app.substep_timing import detect_boundaries, measure_substeps


def gesture(clock=lambda t:t, fps=30, phase=lambda t:t):
    result = []
    for k in range(6*fps+1):
        t = k/fps
        points = {11:(-.2,-1),12:(.2,-1),13:(-.4,-.6),14:(.4,-.6),
                  15:(-.5,-.3),16:(.5,-.3),23:(-.2,0),24:(.2,0),
                  25:(-.2,.7),26:(.2,.7),27:(-.2,1.4),28:(.2,1.4)}
        points[15] = (-.5-.6*(1-math.cos(math.pi*phase(t))),-.3)
        result.append(_make_frame(clock(t),points))
    return result


def test_major_turns_are_detected_without_sustained_pauses():
    data = detect_boundaries(gesture())
    times = [b['time'] for b in data['boundaries'][1:-1]]
    for t in (1,2,3,4,5):
        assert any(abs(x-t) < .12 for x in times)


def test_uniform_slowdown_and_recording_offset():
    result = measure_substeps(gesture(),gesture(clock=lambda t:2+1.4*t))
    assert result['status'] == 'ok'
    assert result['paceRatio'] == pytest.approx(1.4, abs=.08)
    assert len(result['substeps']) >= 4
    for substep in result['substeps'][1:-1]:
        assert substep['durationRatio'] == pytest.approx(1.4, abs=.08)


def test_faster_performance():
    result = measure_substeps(gesture(),gesture(clock=lambda t:.75*t))
    assert result['status'] == 'ok'
    assert result['paceRatio'] == pytest.approx(.75, abs=.08)


def test_local_slow_and_fast_parts_do_not_cancel():
    def clock(t):
        return 1.5*t if t <= 2 else 3+.5*(t-2) if t <= 4 else t
    result = measure_substeps(gesture(),gesture(clock=clock))
    assert result['status'] == 'ok'
    assert result['score'] < 95
    ratios = [s['durationRatio'] for s in result['substeps']]
    assert max(ratios) > 1.3 and min(ratios) < .7


def test_sampling_rate_does_not_count_as_hesitation():
    result = measure_substeps(gesture(fps=30),gesture(fps=60))
    assert result['status'] == 'ok'
    assert result['score'] >= 95


def test_tracking_gap_is_unknown_not_pause():
    ref = gesture()
    usr = [p for p in ref if not 2 < p.time < 3]
    result = measure_substeps(ref,usr)
    assert result['status'] == 'unavailable'
    assert result['score'] is None


def test_static_body_does_not_receive_a_timing_score():
    data = gesture(phase=lambda t:0)
    assert measure_substeps(data,data)['score'] is None


def test_pause_edges_are_preserved_and_hold_duration_is_measured():
    def phase(t):
        return t if t < 2 else 2 if t < 3 else t-1
    ref = gesture(phase=phase)
    result = measure_substeps(ref,ref)
    assert result['status'] == 'ok'
    holds = [s for s in result['substeps'] if s['kind'] == 'hold']
    assert holds and holds[0]['referenceDuration'] > .8
    assert holds[0]['durationRatio'] == 1


def test_boundary_times_are_actual_observations():
    ref,usr = gesture(),gesture(clock=lambda t:1.4*t+2)
    result = measure_substeps(ref,usr)
    for substep in result['substeps']:
        assert substep['referenceStart'] in {p.time for p in ref}
        assert substep['referenceEnd'] in {p.time for p in ref}
        assert substep['practiceStart'] in {p.time for p in usr}
        assert substep['practiceEnd'] in {p.time for p in usr}


@pytest.mark.parametrize('factor', [1, .75, 1.4])
def test_existing_extracted_csv_retains_phases_when_clock_changes(factor):
    path = Path(__file__).resolve().parents[1] / 'output' / 'reze_pose_data.csv'
    if not path.is_file():
        pytest.skip('local extracted dance CSV is not available')
    ref = read_pose_csv(path, reference_start=0, reference_end=6, keyframes=False)
    # Actual extracted positions; only the clock is controlled for this check.
    usr = [PoseFrame(2+factor*p.time,p.xyz,p.angles) for p in ref]
    result = measure_substeps(ref,usr)
    assert result['status'] == 'ok'
    assert result['paceRatio'] == pytest.approx(factor, abs=.05)
    assert result['matchedCoverage'] >= .9
