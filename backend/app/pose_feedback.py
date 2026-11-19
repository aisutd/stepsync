"""Paired video review keypoints and legacy annotated snapshots.

Draws actual MediaPipe keypoints on the corresponding reference and practice frames.
Red circles show landmarks with the largest camera-normalized pose discrepancies.
Only paired times supplied by the scoring path are used (no LLM guesses).
"""
import base64
import csv
import logging
import math
from pathlib import Path
import cv2

logger = logging.getLogger(__name__)
JOINTS = (11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28)
EDGES = ((11,12),(11,13),(13,15),(12,14),(14,16),(11,23),(12,24),
         (23,24),(23,25),(25,27),(24,26),(26,28))


def review_pose_track(video: Path, data: Path, start=None, end=None, sample_hz=10, anchors=()):
    """Image-space keypoints on the original video clock, never DTW-normalized.

    Sample only for display (the scorer's keyframe selection is unchanged).
    Empty/low-confidence frames are retained so tracking gaps hide the overlay.
    """
    samples = {}
    with data.open(newline='', encoding='utf-8') as stream:
        for row in csv.DictReader(stream):
            try:
                time = float(row['timestamp_ms']) / 1000
                if not math.isfinite(time) or time < 0:
                    continue
                if (start is not None and time < start) or (end is not None and time > end):
                    continue
                points = samples.setdefault(time, {})
                joint = int(row['landmark_id'])
                if joint not in JOINTS or str(row.get('pose_present', '1')).lower() in ('0', 'false', 'no'):
                    continue
                if any(row.get(key) not in (None, '') and float(row[key]) < 0.5 for key in ('visibility', 'presence')):
                    continue
                x, y = float(row['x_norm']), float(row['y_norm'])
                if math.isfinite(x) and math.isfinite(y) and 0 <= x <= 1 and 0 <= y <= 1:
                    points[joint] = [joint, round(x, 5), round(y, 5)]
            except (KeyError, TypeError, ValueError):
                continue
    frames, previous_bin = [], None
    for time, points in sorted(samples.items()):
        bucket = math.floor(time * sample_hz)
        # Never downsample the exact pose pairs linked by a correction timestamp.
        if bucket == previous_bin and not any(abs(time - anchor) <= 0.001 for anchor in anchors):
            continue
        frames.append({'time': round(time, 3), 'points': list(points.values())})
        previous_bin = bucket
    # Decode one frame to get the displayed orientation/aspect, including rotation.
    image = _frame(video, start or 0)
    height, width = image.shape[:2] if image is not None else (0, 0)
    return {'width': width, 'height': height, 'frames': frames}


def paired_pose_review(reference_video: Path, practice_video: Path,
                       reference_csv: Path, practice_csv: Path, issues: list[dict],
                       reference_start=None, reference_end=None, measured_feedback=False, mirrored=False):
    """One correction, one practice time and one tutorial time for every flagged section."""
    paired = []
    for issue in issues:
        if issue.get('score', 100) > 80:
            continue
        ref_at = issue.get('worstReferenceTime', issue.get('referenceStart'))
        practice_at = issue.get('worstPracticeTime', issue.get('start'))
        if ref_at is None or practice_at is None or not all(math.isfinite(t) and t >= 0 for t in (ref_at, practice_at)):
            continue
        paired.append({
            'id': issue['id'], 'referenceTime': ref_at, 'practiceTime': practice_at,
            'score': issue['score'], 'feedback': issue['feedback'],
        })
    def track(video, data, start=None, end=None, anchors=()):
        try:
            return review_pose_track(video, data, start, end, anchors=anchors)
        except Exception:
            logger.exception('Could not load review keypoints from %s', data)
            return {'width': 0, 'height': 0, 'frames': []}
    review = {
        'issues': paired,
        'reference': track(reference_video, reference_csv, reference_start, reference_end, [p['referenceTime'] for p in paired]),
        'practice': track(practice_video, practice_csv, anchors=[p['practiceTime'] for p in paired]),
    }
    if measured_feedback:
        review = aligned_pose_review(review, reference_start or 0, mirrored)
    return review


def aligned_pose_review(review, reference_offset, mirrored=False, max_sample_delta=0.05):
    """Measure the DTW-corresponding poses, regardless of inter-video time offset.

    Each frame is looked up on its OWN video's clock. max_sample_delta only
    guards missing display samples near that specific matched frame; it never
    constrains the time difference between the tutorial and the learner.
    """
    reference = review['reference']['frames']
    practice = review['practice']['frames']
    paired = []
    for issue in review['issues']:
        if not reference or not practice:
            continue
        ref = min(reference, key=lambda frame: abs(frame['time'] - issue['referenceTime']))
        usr = min(practice, key=lambda frame: abs(frame['time'] - issue['practiceTime']))
        if (abs(ref['time'] - issue['referenceTime']) > max_sample_delta + 1e-6
                or abs(usr['time'] - issue['practiceTime']) > max_sample_delta + 1e-6):
            continue
        elapsed = ref['time'] - reference_offset
        delta = usr['time'] - elapsed
        if elapsed < 0:
            continue
        measurements = pose_measurements(ref['points'], usr['points'], mirrored)
        if measurements:
            top = measurements[0]
            actual, target = top['practiceAngle'], top['referenceAngle']
            adjustment = ('bend it more' if actual > target else 'straighten it more') if top['joint'].endswith(('elbow', 'knee')) else "match the tutorial's smaller angle" if actual > target else "match the tutorial's larger angle"
            text = (f"At {usr['time']:.2f}s of your recording, your {top['joint']} angle is "
                    f"{actual:.0f}° versus {target:.0f}° in the tutorial. "
                    f"Try to {adjustment} to match this position.")
        elif not ref['points'] or not usr['points']:
            text = (f"At {usr['time']:.2f}s, body tracking is incomplete. "
                    "Keep your full body visible so this moment can be compared reliably.")
        else:
            text = (f"At {usr['time']:.2f}s, no clear joint-angle difference exceeds the comparison tolerance. "
                    "This section's lower score can reflect timing or movement elsewhere in the section; "
                    "there is not enough evidence to prescribe a pose correction at this frame.")
        paired.append({**issue, 'referenceTime': ref['time'], 'practiceTime': usr['time'],
                       'referenceElapsedTime': round(elapsed, 3),
                       'timeDelta': round(delta, 3), 'measurements': measurements,
                       'feedback': text, 'feedbackSource': 'measurements'})
    return {**review, 'issues': paired, 'unmatchedIssueCount': len(review['issues']) - len(paired),
            'referenceOffset': reference_offset, 'matching': 'dtw_movement'}


def pose_measurements(reference_points, practice_points, mirrored=False):
    """Measured joint angles from this exact frame pair, not a canned section label."""
    from .dtw_compare import _make_frame, _mirror_frame, ANGLES
    reference = _make_frame(0, {j: (x, y) for j, x, y in reference_points})
    practice = _make_frame(0, {j: (x, y) for j, x, y in practice_points})
    if mirrored:
        practice = _mirror_frame(practice)
    differences = []
    for name in ANGLES:
        if name not in reference.angles or name not in practice.angles:
            continue
        target, actual = math.degrees(reference.angles[name]), math.degrees(practice.angles[name])
        if abs(actual - target) >= 12:
            differences.append({'joint': name.replace('_', ' '), 'referenceAngle': round(target, 1),
                                'practiceAngle': round(actual, 1), 'differenceDegrees': round(actual - target, 1)})
    return sorted(differences, key=lambda d: abs(d['differenceDegrees']), reverse=True)[:3]


def _nearest_pose(path: Path, time_s: float):
    samples = {}
    with path.open(newline='', encoding='utf-8') as stream:
        for row in csv.DictReader(stream):
            try:
                timestamp = float(row['timestamp_ms']) / 1000
                landmark = int(row['landmark_id'])
                if landmark not in JOINTS or row.get('pose_present', '1').lower() in ('0', 'false'):
                    continue
                if min(float(row.get('visibility') or 0), float(row.get('presence') or 0)) < 0.5:
                    continue
                x, y = float(row['x_norm']), float(row['y_norm'])
                if math.isfinite(x) and math.isfinite(y):
                    samples.setdefault(timestamp, {})[landmark] = (x, y)
            except (KeyError, TypeError, ValueError):
                continue
    if not samples:
        return {}
    t = min(samples, key=lambda t: abs(t-time_s))
    return samples[t] if abs(t-time_s) <= 0.35 else {}


def _frame(path: Path, at_seconds: float):
    capture = cv2.VideoCapture(str(path))
    try:
        capture.set(cv2.CAP_PROP_POS_MSEC, max(0, at_seconds)*1000)
        good, image = capture.read()
        if not good or image is None:
            return None
        height, width = image.shape[:2]
        if width > 520:
            image = cv2.resize(image, (520, round(height * 520 / width)))
        return image
    finally:
        capture.release()


def _draw(frame, points, highlight):
    height, width = frame.shape[:2]
    def px(j):
        x, y = points[j]
        return (max(0,min(width-1,round(x*width))),max(0,min(height-1,round(y*height))))
    for a,b in EDGES:
        if a in points and b in points:
            cv2.line(frame, px(a), px(b), (77,214,147), 2, cv2.LINE_AA)
    for joint in JOINTS:
        if joint not in points: continue
        alert = joint in highlight
        cv2.circle(frame, px(joint), 7 if alert else 4, (45,66,244) if alert else (255,255,255), -1, cv2.LINE_AA)
        if alert:
            cv2.circle(frame, px(joint), 11, (45,66,244), 2, cv2.LINE_AA)
    return frame


def _data_uri(image):
    success, jpg=cv2.imencode('.jpg', image, [cv2.IMWRITE_JPEG_QUALITY, 78])
    if not success:return None
    return 'data:image/jpeg;base64,'+base64.b64encode(jpg.tobytes()).decode('ascii')


def annotated_issue_frames(reference_video: Path, practice_video: Path,
                           reference_csv: Path, practice_csv: Path, issues: list[dict], limit: int = 4):
    """Return at most four image pairs, worst score first. Best-effort diagnostics."""
    output = []
    for issue in sorted((x for x in issues if x.get('score',100) <= 80), key=lambda x:x['score'])[:limit]:
        ref_at = issue.get('worstReferenceTime', (issue['referenceStart'] + issue['referenceEnd']) / 2)
        usr_at = issue.get('worstPracticeTime', (issue['start']+issue['end']) / 2)
        try:
            ref_pts=_nearest_pose(reference_csv, ref_at)
            usr_pts=_nearest_pose(practice_csv, usr_at)
            a=_frame(reference_video, ref_at)
            b=_frame(practice_video, usr_at)
            if a is None or b is None or not ref_pts or not usr_pts: continue
            # rank differences relative to each dancer's hip center and torso size
            def normalized(points):
                required=(11,12,23,24)
                if not all(j in points for j in required):return {}
                hip=tuple((points[23][k]+points[24][k])/2 for k in range(2))
                shoulder=tuple((points[11][k]+points[12][k])/2 for k in range(2))
                scale=math.dist(hip,shoulder)
                return {j: ((p[0]-hip[0])/scale,(p[1]-hip[1])/scale) for j,p in points.items()} if scale>0.025 else {}
            r,u=normalized(ref_pts),normalized(usr_pts)
            diffs=sorted(((math.dist(r[j],u[j]),j) for j in r.keys() & u.keys()),reverse=True)
            highlight={j for diff,j in diffs[:4] if diff>0.15}
            a=_draw(a,ref_pts,highlight)
            b=_draw(b,usr_pts,highlight)
            output.append({'id':issue['id'],'practiceTime':round(usr_at,2),
                           'referenceTime':round(ref_at,2),'joints':sorted(highlight),
                           'referenceImage':_data_uri(a),'practiceImage':_data_uri(b)})
        except Exception:
            logger.exception('Could not render visual feedback for interval %s',issue.get('id'))
    return output
