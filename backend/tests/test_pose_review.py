import csv

import numpy as np

from app import pose_feedback
from app.dtw_compare import compare_csv, read_pose_csv, _dtw, _mirror_frame
from test_dtw_compare import _make_csv
from test_practice_step import setup as practice_setup, practice


def write_track(path, times):
    with path.open('w', newline='') as stream:
        writer = csv.writer(stream)
        writer.writerow(['timestamp_ms', 'pose_present', 'landmark_id', 'x_norm', 'y_norm', 'visibility', 'presence'])
        for time in times:
            writer.writerow([time * 1000, 1, 11, .4, .3, 1, 1])
            writer.writerow([time * 1000, 1, 12, .6, .3, .1, 1])  # unreliable
            writer.writerow([time * 1000, 1, 23, 'nan', .5, 1, 1])
        writer.writerow([4000, 0, 11, .4, .3, 1, 1])  # no pose


def test_every_correction_has_both_timestamps_without_four_image_limit(tmp_path, monkeypatch):
    ref, usr = tmp_path / 'ref.csv', tmp_path / 'usr.csv'
    write_track(ref, [10 + i / 10 for i in range(30)])
    write_track(usr, [i / 10 for i in range(30)])
    monkeypatch.setattr(pose_feedback, '_frame', lambda *_: np.zeros((90, 160, 3)))
    issues = [{'id': str(i), 'score': 60, 'feedback': f'Correct your left arm {i}.',
               'worstReferenceTime': 10 + i / 10, 'worstPracticeTime': i / 10} for i in range(8)]
    issues.append({'id': 'good', 'score': 95, 'feedback': 'Good.'})
    result = pose_feedback.paired_pose_review(tmp_path / 'ref.mp4', tmp_path / 'usr.mp4', ref, usr, issues, 10, 12)
    assert len(result['issues']) == 8
    for original, paired in zip(issues, result['issues']):
        assert paired['referenceTime'] == original['worstReferenceTime']
        assert paired['practiceTime'] == original['worstPracticeTime']
        assert paired['feedback'] == original['feedback']
    assert result['reference']['width'] == 160 and result['reference']['height'] == 90
    assert all(10 <= frame['time'] <= 12 for frame in result['reference']['frames'])
    assert result['practice']['frames'][0]['time'] == 0
    assert all(all(point[0] == 11 for point in frame['points']) for frame in result['practice']['frames'])
    assert next(f for f in result['practice']['frames'] if f['time'] == 4)['points'] == []


def test_exact_error_frames_survive_display_downsampling(tmp_path, monkeypatch):
    path = tmp_path / 'pose.csv'
    write_track(path, [10, 10.033, 10.067, 10.1])
    monkeypatch.setattr(pose_feedback, '_frame', lambda *_: np.zeros((90, 160, 3)))
    track = pose_feedback.review_pose_track(tmp_path / 'video.mp4', path, 10, 11, anchors=[10.067])
    assert 10.067 in [frame['time'] for frame in track['frames']]
    assert 10.033 not in [frame['time'] for frame in track['frames']]


def test_overlay_failure_does_not_remove_paired_errors(tmp_path):
    issue = {'id': '1', 'score': 70, 'feedback': 'Bend your left knee.', 'worstReferenceTime': 12.4, 'worstPracticeTime': 1.3}
    result = pose_feedback.paired_pose_review(tmp_path / 'ref.mp4', tmp_path / 'usr.mp4', tmp_path / 'missing.csv', tmp_path / 'missing.csv', [issue])
    assert len(result['issues']) == 1
    assert result['reference']['frames'] == [] and result['practice']['frames'] == []


def test_error_timestamps_are_a_real_alignment_pair_on_original_clocks(tmp_path):
    ref_path, usr_path = tmp_path / 'ref.csv', tmp_path / 'usr.csv'
    _make_csv(ref_path)
    _make_csv(usr_path, stretch=1.4, bad=True)
    result = compare_csv(ref_path, usr_path, reference_start=2, reference_end=5)
    ref = read_pose_csv(ref_path, reference_start=2, reference_end=5)
    usr = read_pose_csv(usr_path)
    if result['mirrored']:
        usr = [_mirror_frame(frame) for frame in usr]
    pairs = {(round(ref[i].time, 3), round(usr[j].time, 3)) for i, j in _dtw(ref, usr)}
    assert result['steps']
    for section in result['steps']:
        assert (section['worstReferenceTime'], section['worstPracticeTime']) in pairs
        assert section['referenceStart'] <= section['worstReferenceTime'] <= section['referenceEnd']


def test_practice_endpoint_returns_paired_clocks_and_overlay_tracks(practice_setup, monkeypatch, video):
    from app import main
    fake, pose, client_for = practice_setup
    fake.seed_attempt('s1', 95)
    pose.trim_ms = (2000, 4500)
    # Transport/scoring fixtures are synthetic; the real alignment is checked above.
    def normalize(path, settings):
        normalized = path.with_name('practice_normalized.mp4')
        normalized.write_bytes(video.read_bytes())
        return normalized
    monkeypatch.setattr(main, 'normalize_for_analysis', normalize)
    monkeypatch.setattr(pose_feedback, '_frame', lambda *_: np.zeros((90, 160, 3)))
    sections = [{'id': str(i), 'score': 60, 'feedback': f'Bend your knee {i}.',
                 'referenceStart': 2 + i / 10, 'referenceEnd': 2.1 + i / 10,
                 'start': i / 10, 'end': .1 + i / 10,
                 'worstReferenceTime': 2 + i / 10, 'worstPracticeTime': i / 10} for i in range(8)]
    monkeypatch.setattr(main, 'compare_csv', lambda *args, **kwargs: {'overallScore': 60, 'steps': sections})
    with client_for() as client:
        response = practice(client, 's2')
        assert response.status_code == 200, response.text
        playback_path = response.json()['practiceVideoPath']
        assert client.get(playback_path).status_code == 401
        playback = client.get(playback_path, headers={'Authorization': 'Bearer good-token'})
        assert playback.status_code == 200 and playback.content == video.read_bytes()
        assert playback.headers['content-type'] == 'video/mp4'
        partial = client.get(playback_path, headers={'Authorization': 'Bearer good-token', 'Range': 'bytes=0-15'})
        assert partial.status_code == 206 and partial.content == video.read_bytes()[:16]
        monkeypatch.setattr(main.SupabaseStore, 'user_id_for_token', lambda *args: 'other-user')
        assert client.get(playback_path, headers={'Authorization': 'Bearer other-token'}).status_code == 404
    assert response.status_code == 200, response.text
    result = response.json()
    assert not result['passed'] and result['stepIndex'] == 1
    review = result['poseReview']
    assert len(review['issues']) == 8
    assert all(2 <= frame['time'] <= 4.5 for frame in review['reference']['frames'])
    assert review['practice']['frames'][0]['time'] == 0
    assert review['reference']['width'] == 160
    for original,issue in zip(sections,review['issues']):
        assert issue['referenceTime'] == original['worstReferenceTime']
        assert issue['practiceTime'] == original['worstPracticeTime']
        assert issue['feedbackSource'] == 'measurements'


def test_aligned_review_preserves_different_times_for_matching_movements():
    review = {'issues': [{'id': '1', 'referenceTime': 12, 'practiceTime': 3.7, 'score': 60, 'feedback': 'old'}],
              'reference': {'frames': [{'time': 12, 'points': []}]},
              'practice': {'frames': [{'time': 2.03, 'points': []}, {'time': 3.7, 'points': []}]}}
    result = pose_feedback.aligned_pose_review(review, reference_offset=10)
    issue = result['issues'][0]
    assert issue['practiceTime'] == 3.7 and issue['referenceElapsedTime'] == 2
    assert issue['timeDelta'] == 1.7
    assert 'tracking is incomplete' in issue['feedback']


def test_aligned_review_allows_large_recording_start_offset():
    review = {'issues': [{'id': '1', 'referenceTime': 12, 'practiceTime': 3.7, 'score': 60, 'feedback': 'old'}],
              'reference': {'frames': [{'time': 12, 'points': []}]},
              'practice': {'frames': [{'time': 3.7, 'points': []}]}}
    result = pose_feedback.aligned_pose_review(review, reference_offset=10)
    assert result['issues'][0]['practiceTime'] == 3.7
    assert result['unmatchedIssueCount'] == 0


def test_aligned_review_does_not_substitute_an_unrelated_frame():
    review = {'issues': [{'id':'1','referenceTime':12,'practiceTime':3.7,'score':60,'feedback':'old'}],
              'reference':{'frames':[{'time':12,'points':[]}]},
              'practice':{'frames':[{'time':2,'points':[]}]}}
    result = pose_feedback.aligned_pose_review(review, reference_offset=10)
    assert result['issues'] == [] and result['unmatchedIssueCount'] == 1


def test_feedback_evidence_changes_with_the_actual_pose():
    straight = [[11, .4, .2], [13, .4, .4], [15, .4, .6]]
    bent = [[11, .4, .2], [13, .4, .4], [15, .6, .4]]
    a = pose_feedback.pose_measurements(straight, bent)
    b = pose_feedback.pose_measurements(bent, straight)
    assert a[0]['joint'] == 'left elbow'
    assert a[0]['differenceDegrees'] == -90
    assert b[0]['differenceDegrees'] == 90
