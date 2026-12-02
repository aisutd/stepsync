import pytest

from app.dtw_compare import compare_csv
from app.feedback_events import movement_events


def test_identity_and_opt_in_timing(tmp_path, scoring_csv):
    pose = scoring_csv(tmp_path / "pose.csv")
    result = compare_csv(pose, pose, include_timing=True)
    assert result["overallScore"] == result["movementScore"] == result["timingScore"] == 100
    assert result["mirrored"] is False
    assert result["scoringVersion"] == "2-dtw-travel-vec"
    assert result["scoringFrames"] == "all_smoothed"
    assert result["scoreBasis"] == "movement_and_timing"
    assert compare_csv(pose, pose)["timing"]["status"] == "disabled"


def test_slower_recording_provides_timing_coaching(tmp_path, scoring_csv):
    reference = scoring_csv(tmp_path / "ref.csv")
    practice = scoring_csv(tmp_path / "practice.csv", duration=2700)
    result = compare_csv(reference, practice, include_timing=True)
    assert isinstance(result["timingScore"], int) and result["timingScore"] < 100
    assert result["tempoRatio"] > 1
    assert any(event["code"] == "pace_slow" for event in result["annotations"])


def test_tracking_gap_returns_a_movement_score_without_timing(tmp_path, scoring_csv):
    reference = scoring_csv(tmp_path / "ref.csv")
    practice = scoring_csv(tmp_path / "practice.csv", gap=True)
    result = compare_csv(reference, practice, include_timing=True)
    assert result["timingScore"] is None and result["tempoRatio"] is None
    assert result["timing"]["status"] == "unavailable"
    assert result["scoreBasis"] == "movement_only"
    assert isinstance(result["overallScore"], int)
    assert result["overallScore"] == result["movementScore"]


@pytest.mark.parametrize("amplitude", [0, .4])
def test_small_movements_are_capped_by_travel(tmp_path, scoring_csv, amplitude):
    reference = scoring_csv(tmp_path / "ref.csv")
    practice = scoring_csv(tmp_path / "practice.csv", amplitude=amplitude)
    result = compare_csv(reference, practice, include_timing=True)
    assert result["movementScore"] == round(result["movement"]["travelScore"])
    assert result["movementScore"] < result["movement"]["dtwScore"]


def test_mirrored_feedback_uses_the_practice_side(tmp_path, scoring_csv):
    reference = scoring_csv(tmp_path / "ref.csv")
    mirrored = scoring_csv(tmp_path / "mirrored.csv", mirrored=True)
    perfect = compare_csv(reference, mirrored, include_timing=True)
    assert perfect["mirrored"] is True and perfect["overallScore"] == 100

    mirrored = scoring_csv(mirrored, mirrored=True, offset=.35)
    result = compare_csv(reference, mirrored, include_timing=True)
    assert result["mirrored"] is True
    assert any("right hand" in step["feedback"].lower() for step in result["steps"])
    assert any(event["referenceBodyPart"] == "left arm" and event["bodyPart"] == "right arm"
               for event in result["annotations"])


def test_feedback_accepts_missing_movement_details():
    assert movement_events([], [], [], None) == []
