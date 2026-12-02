import cv2
import numpy as np
import pytest


@pytest.fixture
def video(tmp_path):
    path = tmp_path / "sample.mp4"
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), 10, (160, 120))
    assert writer.isOpened(), "The test environment needs an MP4 encoder."
    try:
        for index in range(20):
            image = np.zeros((120, 160, 3), dtype=np.uint8)
            image[:, :, 2] = 200  # Red in OpenCV BGR.
            image[:, index:index + 10, 1] = 100
            writer.write(image)
    finally:
        writer.release()
    return path



@pytest.fixture(autouse=True)
def isolated_downloads(tmp_path, monkeypatch):
    directory = tmp_path / "data" / "videos"
    monkeypatch.setenv("STEPSYNC_DATA_DIRECTORY", str(directory.parent))
    return directory


@pytest.fixture(autouse=True)
def fake_pose_runner(monkeypatch):
    from app.pose_processing import PoseArtifacts

    def run(video_path, output_directory, model_path, timeout_seconds):
        assert video_path.is_file()
        output_directory.mkdir(parents=True, exist_ok=True)
        preview = output_directory / "skeleton_preview.mp4"
        data = output_directory / "pose_data.csv"
        preview.write_bytes(b"mock preview")
        data.write_text("frame_index,pose_present\n0,0\n")
        return PoseArtifacts(preview, data)

    monkeypatch.setattr("app.main.run_pose_extraction", run)


@pytest.fixture(autouse=True)
def no_real_supabase(monkeypatch):
    """Tests must never write to the team's real Supabase project."""
    monkeypatch.delenv("STEPSYNC_SUPABASE_URL", raising=False)
    monkeypatch.delenv("STEPSYNC_SUPABASE_SECRET_KEY", raising=False)
    # Nor call Gemini: coaching tests inject a mocked transport instead.
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)


@pytest.fixture
def scoring_csv():
    """Write a short asymmetric reach with known timing and optional tracking gaps."""
    import csv
    import math

    from app.dtw_compare import MIRROR_IDS

    base = {
        11: (-.30, -1), 12: (.30, -1), 13: (-.55, -.65), 14: (.55, -.65),
        15: (-.65, -.32), 16: (.65, -.32), 23: (-.22, 0), 24: (.22, 0),
        25: (-.23, .70), 26: (.23, .70), 27: (-.23, 1.40), 28: (.23, 1.40),
    }

    def write(path, *, amplitude=.8, duration=2000, gap=False, mirrored=False, offset=0):
        with path.open("w", newline="") as stream:
            writer = csv.writer(stream)
            writer.writerow(["frame_index", "timestamp_ms", "landmark_id", "x_norm", "y_norm",
                             "hip_relative_x_norm", "hip_relative_y_norm"])
            for frame, timestamp in enumerate(range(0, duration + 1, 50)):
                if gap and 750 < timestamp < 1250:
                    continue
                height = amplitude * (1 - math.cos(2 * math.pi * timestamp / duration)) / 2
                points = dict(base)
                points[15] = (-.65, -.32 - height + offset)
                points[13] = (-.55, -.65 - .4 * height)
                if mirrored:
                    points = {MIRROR_IDS[joint]: (-x, y) for joint, (x, y) in points.items()}
                for joint, (x, y) in points.items():
                    writer.writerow([frame, timestamp, joint, .5 + .25*x, .5 + .25*y, x, y])
        return path

    return write
