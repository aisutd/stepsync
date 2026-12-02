"""Local YouTube intake API with synchronous pose extraction."""

import csv
import logging
import re
import shutil
import time
import uuid
from dataclasses import asdict
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Callable

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel

from .config import Settings
from .handoff import ProcessingState
from .pose_cache import PoseCache, extraction_version
from .pose_processing import PoseArtifacts, run_pose_extraction
from .video import VideoError, validate_video, normalize_for_analysis
from . import practice_media
from .practice_media import (TrimError, check_interval_in_media, mirror_pose_csv, orient_to_learner,
                             practice_interval)
from .gemini_coach import GeminiCoach, add_coaching
from .youtube import download_video, validate_url
from .storage import save_video
from .dtw_compare import compare_csv
from .pose_feedback import annotated_issue_frames
from .progress import MAX_TITLE_LENGTH, can_practice, clean_title, dance_progress, passed, title_key
from .segmentation import segment_steps, steps_from_ranges
from .supabase_store import AttemptUnconfirmedError, StepInUseError, StepsChangedError, SupabaseError, SupabaseStore, step_from_row, add_motion_features, load_pose_frames

logger = logging.getLogger(__name__)

# Videos uploaded from the phone app by POST /analyze.
UPLOAD_DIR = Path(__file__).resolve().parent.parent / "uploads"
UPLOAD_SUFFIXES = {".mp4", ".mov", ".m4v", ".webm"}
MAX_UPLOAD_BYTES = 300 * 1024 * 1024  # 300 MB per video


class MetadataResponse(BaseModel):
    duration_seconds: float
    width: int
    height: int
    fps: float
    frame_count: int
    rotation_degrees: float
    timestamp_source: str


class YouTubeRequest(BaseModel):
    url: str
    # The name the user gave the dance; must differ from the names of their other dances.
    title: str | None = None


class StepResponse(BaseModel):
    step_index: int
    label: str
    start_ms: int
    end_ms: int
    intensity: str
    focus: list[str]


class StepRange(BaseModel):
    start_ms: int
    end_ms: int
    # Position (0-based) of the saved step this one continues, keeping its id; null for a new step
    # (the right half of a split). Leave it out on every step to map steps one-to-one.
    source: int | None = None


class StepsUpdate(BaseModel):
    steps: list[StepRange]
    saved_count: int | None = None  # how many steps the app thinks are saved, to catch stale edits


MIN_EDITED_STEP_MS = 200
MAX_EDITED_STEPS = 200


class UploadResponse(BaseModel):
    status: ProcessingState
    source_url: str
    filename: str
    size_bytes: int
    metadata: MetadataResponse
    pose_processing: str
    persisted: bool
    saved_path: str
    pose_preview_path: str | None = None
    pose_data_path: str | None = None
    pose_error_code: str | None = None
    pose_error: str | None = None
    # Supabase: "saved", "not_configured", "skipped" (no keypoints) or "failed".
    supabase_status: str = "not_configured"
    supabase_dance_id: str | None = None
    supabase_error: str | None = None
    frames_saved: int | None = None
    # Learnable steps found in the dance (empty when no dancer was detected).
    steps: list[StepResponse] = []


_FROM_ENV = object()


def create_app(
    settings: Settings | None = None,
    pose_runner: Callable[[Path, Path, Path, float], PoseArtifacts] | None = None,
    supabase_store: "SupabaseStore | None | object" = _FROM_ENV,
    coach: "GeminiCoach | None | object" = _FROM_ENV,
    pose_cache: "PoseCache | None | object" = _FROM_ENV,
) -> FastAPI:
    settings = settings or Settings.from_env()
    if pose_cache is _FROM_ENV:
        # Reuse raw extraction for identical uploads with the real extractor. An injected runner
        # (tests, tools) gets a cache only when one is passed in explicitly.
        pose_cache = default_pose_cache(settings) if pose_runner is None else None
    pose_runner = pose_runner or run_pose_extraction
    store = SupabaseStore.from_env() if supabase_store is _FROM_ENV else supabase_store
    # Gemini coaching is optional: without GEMINI_API_KEY every cue is rules-based.
    coach = GeminiCoach.from_env() if coach is _FROM_ENV else coach
    app = FastAPI(title="StepSync local video backend", description=(
        "Validated videos are saved locally and processed by the pose extractor. "
        "Supabase authentication and dance storage are available when configured."
    ))

    # Lets the Expo web build (a different origin) call the API during development.
    app.add_middleware(
        CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"],
    )

    @app.get("/health")
    def health() -> dict:
        return {"status": "ok"}

    @app.exception_handler(VideoError)
    async def video_error_handler(request, error):
        return JSONResponse(status_code=error.status_code,
                            content={"error": {"code": error.code, "message": error.message}})

    @app.exception_handler(RequestValidationError)
    async def request_error_handler(request, error):
        message = ("Send a JSON object with a nonempty string in the 'url' field."
                   if request.url.path == "/reference-videos" else "The request body doesn't have the expected fields.")
        return JSONResponse(status_code=422, content={"error": {"code": "invalid_request", "message": message}})

    @app.post("/reference-videos", response_model=UploadResponse, status_code=200)
    def upload_video(request: YouTubeRequest, authorization: str | None = Header(default=None)):
        title = clean_title(request.title or "")
        if request.title is not None and not title:
            raise HTTPException(422, "Give the dance a name.")
        if len(title) > MAX_TITLE_LENGTH:
            raise HTTPException(422, f"Keep the dance name under {MAX_TITLE_LENGTH} characters.")
        if title:
            # Checked before downloading anything, so a taken name fails fast.
            owner_id = current_user(authorization)
            if owner_id and name_taken(owner_id, title):
                raise HTTPException(409, f'You already have a dance called "{title}". Pick a different name.')
        try:
            url = validate_url(request.url)
            with TemporaryDirectory(prefix="stepsync-youtube-") as directory:
                downloaded = download_video(url, Path(directory), settings)
                path = downloaded.path
                if path.suffix.lower() not in settings.allowed_extensions:
                    raise VideoError("unsupported_format", "MP4 is not enabled in the configured extension allowlist.", 415)
                size = path.stat().st_size
                if size > settings.max_upload_bytes:
                    raise VideoError("upload_too_large", f"File exceeds the {settings.max_upload_bytes}-byte limit.", 413)
                if size == 0:
                    raise VideoError("empty_file", "The downloaded video is empty.")
                metadata = validate_video(path, settings)
                saved = save_video(path, title or downloaded.title, settings.video_directory)
            try:
                artifacts = pose_runner(
                    saved, settings.pose_results_directory / saved.stem,
                    settings.pose_model_path, settings.pose_processing_timeout_seconds,
                )
            except Exception as error:
                logger.exception("Pose processing failed for saved video %s", saved)
                return UploadResponse(
                    status=ProcessingState.failed, source_url=url, filename=saved.name,
                    size_bytes=size, metadata=MetadataResponse(**asdict(metadata)),
                    pose_processing="failed", persisted=True, saved_path=str(saved),
                    pose_error_code=error.code if isinstance(error, VideoError) else "pose_processing_failed",
                    pose_error=error.message if isinstance(error, VideoError) else "Pose extraction failed. Check the backend logs.",
                    supabase_status="skipped",
                    supabase_error="Nothing was saved to Supabase because pose extraction failed.",
                )
            supabase_result = save_to_supabase(
                store, artifacts.data_path, url, title or clean_title(downloaded.title), saved, metadata, authorization,
            )
            return UploadResponse(
                status=ProcessingState.completed, source_url=url, filename=saved.name,
                size_bytes=size, metadata=MetadataResponse(**asdict(metadata)),
                pose_processing="completed", persisted=True, saved_path=str(saved),
                pose_preview_path=str(artifacts.preview_path), pose_data_path=str(artifacts.data_path),
                **supabase_result,
            )
        except VideoError:
            raise
        except Exception:
            logger.exception("Local video validation failed")
            raise VideoError("processing_failed", "Video inspection failed unexpectedly. Check the backend logs.", 500)

    @app.get("/videos/{filename}")
    def video_file(filename: str):
        """Stream a video saved by /reference-videos, so the app can preview it.

        Supports HTTP range requests, which iOS needs to play video.
        Only bare filenames from the saved-videos folder are served (see find_saved_video).
        """
        path = find_saved_video(filename, settings.video_directory)
        return FileResponse(path, media_type="video/mp4")

    def current_user(authorization: str | None) -> str | None:
        """The signed-in user's id, or None without Supabase or a valid login."""
        if store is None or not authorization or not authorization.lower().startswith("bearer "):
            return None
        return store.user_id_for_token(authorization[7:].strip())

    def name_taken(owner_id: str, title: str) -> bool:
        try:
            return title_key(title) in {title_key(t) for t in store.dance_titles(owner_id)}
        except SupabaseError as error:
            raise HTTPException(502, str(error))

    def signed_in_user(authorization: str | None) -> str:
        if store is None:
            raise HTTPException(503, "The backend isn't connected to Supabase.")
        owner_id = None
        if authorization and authorization.lower().startswith("bearer "):
            owner_id = store.user_id_for_token(authorization[7:].strip())
        if owner_id is None:
            raise HTTPException(401, "Log in to see your dances.")
        return owner_id

    def dance_summary(row: dict, user_id: str) -> dict:
        video_path = row.get("video_path") or ""
        try:
            video_available = bool(video_path) and find_saved_video(video_path, settings.video_directory).is_file()
        except HTTPException:
            video_available = False  # saved by another teammate's backend, so the file isn't here
        return {
            "id": row["id"],
            "title": row.get("title") or "Untitled dance",
            "source_url": row.get("source_url"),
            "video_path": video_path or None,
            "video_available": video_available,
            "duration_ms": row.get("duration_ms"),
            "status": row.get("status") or "ready",
            "is_public": bool(row.get("is_public")),
            "mine": row.get("owner_id") == user_id,
            "step_count": row.get("step_count", 0),
            "created_at": row.get("created_at"),
        }

    @app.get("/dances")
    def list_dances(authorization: str | None = Header(default=None)) -> dict:
        """The signed-in user's dances and public ones, newest first, for the home screen."""
        user_id = signed_in_user(authorization)
        try:
            rows = store.list_dances(user_id)
        except SupabaseError as error:
            raise HTTPException(502, str(error))
        try:
            completed = store.progress_by_dance(user_id)
        except SupabaseError:
            logger.exception("Could not read user_dance_progress")
            completed = {}  # the list still works without progress
        return {"dances": [{**dance_summary(row, user_id), "steps_completed": completed.get(row["id"], 0)}
                           for row in rows]}

    @app.get("/dances/{dance_id}")
    def get_dance(dance_id: str, authorization: str | None = Header(default=None),
                  repair_progress: bool = False) -> dict:
        """One dance with its steps, for the dance screen.

        Progress is always derived from the recorded attempts. repair_progress=true also rewrites the
        user's progress summary row from them (after a practice response said progress couldn't be
        refreshed); it never records an attempt."""
        user_id = signed_in_user(authorization)
        try:
            found = store.get_dance_with_steps(dance_id)
        except SupabaseError as error:
            raise HTTPException(502, str(error))
        if found is None:
            raise HTTPException(404, "That dance doesn't exist.")
        row, steps = found
        if row.get("owner_id") != user_id and not row.get("is_public"):
            raise HTTPException(404, "That dance doesn't exist.")
        progress = progress_for(user_id, dance_id, steps)
        summary = dance_summary({**row, "step_count": len(steps)}, user_id)
        width, height = video_display_size(row.get("video_path")) if summary["video_available"] else (None, None)
        body = {**summary, "video_width": width, "video_height": height,
                "steps": [step_from_row(i, step) for i, step in enumerate(steps)],
                "progress": progress}
        if repair_progress:
            try:
                save_summary(user_id, dance_id, steps, progress)
                body["progressSummarySaved"] = True
            except SupabaseError as error:
                logger.warning("Could not repair the progress summary: %s", error)
                body["progressSummarySaved"] = False
        return body

    def save_summary(user_id: str, dance_id: str, steps: list[dict], progress: dict) -> None:
        current = progress["current_step"]
        store.save_progress(user_id, dance_id, progress["steps_completed"],
                            steps[current]["id"] if current < len(steps) else None)

    def video_display_size(video_path: str | None) -> tuple[int | None, int | None]:
        """Upright width and height of a saved dance video (rotation metadata applied), cached."""
        try:
            path = find_saved_video(video_path or "", settings.video_directory)
            key = (str(path), path.stat().st_mtime_ns)
            if key not in display_sizes:
                display_sizes[key] = practice_media.display_size(path)
            return display_sizes[key]
        except Exception:
            return None, None

    display_sizes: dict = {}

    def progress_for(user_id: str, dance_id: str, steps: list[dict]) -> dict:
        return dance_progress(steps, attempts_for(user_id, dance_id))

    def attempts_for(user_id: str, dance_id: str) -> list[dict]:
        try:
            return store.step_attempts(user_id, dance_id)
        except SupabaseError as error:
            raise HTTPException(502, str(error))

    @app.post("/dances/{dance_id}/steps/{step_id}/practice")
    def practice_step(
        dance_id: str,
        step_id: str,
        practice: UploadFile = File(...),
        practice_start_ms: int | None = Form(None),
        practice_end_ms: int | None = Form(None),
        practice_mirrored: bool = Form(False),
        authorization: str | None = Header(default=None),
    ) -> dict:
        """Score a recording of one step against that step of the tutorial and save the attempt.

        A step is mastered with a score over 80. Only the current step (the first one not mastered)
        and steps already mastered can be practiced; later ones stay locked.

        practice_start_ms/practice_end_ms (both or neither) select the part of the take that is
        scored; without them the whole take is scored. practice_mirrored=true reflects the take's
        extracted poses before scoring, matching a take the dancer mirrored in the app.
        """
        user_id = signed_in_user(authorization)
        try:
            trim = practice_interval(practice_start_ms, practice_end_ms)
        except TrimError as error:
            raise HTTPException(422, str(error)) from error
        try:
            found = store.get_dance_with_steps(dance_id)
        except SupabaseError as error:
            raise HTTPException(502, str(error))
        if found is None or (found[0].get("owner_id") != user_id and not found[0].get("is_public")):
            raise HTTPException(404, "That dance doesn't exist.")
        row, steps = found
        index = next((i for i, step in enumerate(steps) if step["id"] == step_id), None)
        if index is None:
            raise HTTPException(404, "That step isn't part of this dance.")
        prior_attempts = attempts_for(user_id, dance_id)
        progress = dance_progress(steps, prior_attempts)
        if not can_practice(progress, index):
            raise HTTPException(403, f"Master step {progress['current_step'] + 1} first to unlock step {index + 1}.")
        boundaries = step_boundaries(steps[index]["start_ms"], steps[index]["end_ms"])

        try:
            video = find_saved_video(row.get("video_path") or "", settings.video_directory)
        except HTTPException:
            raise HTTPException(409, "This dance's video isn't on this backend (it was uploaded through another "
                                     "teammate's backend), so it can't be scored here.")
        session_id = uuid.uuid4().hex
        session_dir = UPLOAD_DIR / session_id
        session_dir.mkdir(parents=True)
        practice_path = original_practice = save_upload(practice, session_dir, "practice")
        model, timeout = settings.pose_model_path, settings.pose_processing_timeout_seconds
        reference_dir = settings.pose_results_directory / video.stem
        reference_csv = reference_dir / "pose_data.csv"
        if not _csv_has_scoring_columns(reference_csv):
            reference_csv = pose_runner(video, reference_dir, model, timeout).data_path
        practice_path = normalize_for_analysis(practice_path, settings)
        practice_bounds = trim_bounds(trim, practice_path)
        # Pose extraction runs once per distinct take (reused for identical bytes).
        practice_csv = extract_poses(original_practice, practice_path, session_dir / "practice_pose")
        analysis_csv = (mirror_pose_csv(practice_csv, session_dir / "practice_pose_mirrored.csv")
                        if practice_mirrored else practice_csv)
        try:
            result = compare_csv(reference_csv, analysis_csv, include_timing=True, **boundaries, **practice_bounds)
        except ValueError as error:
            raise HTTPException(422, str(error)) from error

        result["visualIssues"] = annotated_issue_frames(
            reference_video=video, practice_video=practice_path,
            reference_csv=reference_csv, practice_csv=practice_csv, issues=result["steps"],
        )
        add_review_media(result, video, reference_csv, boundaries, practice_path, practice_csv,
                         practice_bounds, practice_mirrored)
        finish_assessment(result, practice_mirrored)
        score = int(result["overallScore"])
        eligible = result.get("masteryEligible") is True
        # passed is the assessment result; saving never changes it.
        response = {"sessionId": session_id, **result, "stepId": step_id, "stepIndex": index,
                    "passed": eligible and passed(score), "attemptSaved": False,
                    "saveStatus": "not_counted", "progressConfirmed": True, "progress": progress}
        if not eligible:
            # Timing couldn't be measured: show the movement score, but don't count or save the attempt.
            return response
        # Stage 1: the attempt insert. Only this decides attemptSaved.
        try:
            store.record_attempt(user_id, dance_id, step_id, score)
        except AttemptUnconfirmedError as error:
            logger.error("Attempt save unconfirmed: %s", error)
            response.update(saveStatus="unconfirmed", progressConfirmed=False, progress_error=(
                "Your score is shown, but the save could not be confirmed. Refresh your progress to see "
                "whether this attempt counted before recording again."))
            return response
        except SupabaseError as error:
            logger.error("Could not save the attempt: %s", error)
            response.update(saveStatus="failed",
                            progress_error=f"Your score couldn't be saved, so it won't count yet. {error}")
            return response
        response.update(attemptSaved=True, saveStatus="saved")
        # Stage 2: re-read the recorded attempts. Without it, the attempts read before scoring plus
        # this confirmed one are the most reliable progress available.
        refreshed = True
        try:
            progress = dance_progress(steps, store.step_attempts(user_id, dance_id))
        except SupabaseError as error:
            logger.error("Attempt saved; progress read failed: %s", error)
            progress = dance_progress(steps, [*prior_attempts, {"step_id": step_id, "score": score}])
            refreshed = False
        # Stage 3: the progress summary row (the home screen's count); recoverable from the attempts.
        try:
            save_summary(user_id, dance_id, steps, progress)
        except SupabaseError as error:
            logger.error("Attempt saved; progress summary write failed: %s", error)
            refreshed = False
        response["progress"] = progress
        if not refreshed:
            response.update(progressConfirmed=False, progress_error="Attempt saved. Progress could not be refreshed.")
        return response

    @app.delete("/dances/{dance_id}", status_code=204)
    def delete_dance(dance_id: str, authorization: str | None = Header(default=None)) -> None:
        """Delete one of your dances: its steps, keyframes, pose data and everyone's practice on it,
        plus the video and pose files on this backend once no other dance uses them."""
        user_id = signed_in_user(authorization)
        try:
            found = store.get_dance_with_steps(dance_id)
        except SupabaseError as error:
            raise HTTPException(502, str(error))
        if found is None:
            raise HTTPException(404, "That dance doesn't exist.")
        row, steps = found
        if row.get("owner_id") != user_id:
            if not row.get("is_public"):
                raise HTTPException(404, "That dance doesn't exist.")
            raise HTTPException(403, "You can only delete your own dances.")
        try:
            store.delete_dance(dance_id, [step["id"] for step in steps])
        except SupabaseError as error:
            raise HTTPException(502, str(error))
        remove_saved_files(row.get("video_path"))

    def remove_saved_files(video_path: str | None) -> None:
        """Best effort: the dance is already gone from Supabase, so a file left behind only costs disk."""
        if not video_path:
            return
        try:
            if store.video_in_use(video_path):
                return
            video = find_saved_video(video_path, settings.video_directory)
        except (HTTPException, SupabaseError):
            return
        shutil.rmtree(settings.pose_results_directory / video.stem, ignore_errors=True)
        try:
            video.unlink()
        except OSError:
            logger.exception("Could not delete %s", video)

    @app.put("/dances/{dance_id}/steps")
    def update_dance_steps(dance_id: str, body: StepsUpdate, authorization: str | None = Header(default=None)) -> dict:
        """Save steps edited in the app: cuts moved, steps split or merged. Steps that continue a saved
        step keep its id, so practice data pointing at them keeps working."""
        if store is None:
            raise HTTPException(503, "The backend isn't connected to Supabase.")
        owner_id = None
        if authorization and authorization.lower().startswith("bearer "):
            owner_id = store.user_id_for_token(authorization[7:].strip())
        if owner_id is None:
            raise HTTPException(401, "Log in to edit steps.")
        try:
            dance = store.get_dance(dance_id)
        except SupabaseError as error:
            raise HTTPException(502, str(error))
        if dance is None:
            raise HTTPException(404, "That dance doesn't exist.")
        if dance["owner_id"] != owner_id:
            raise HTTPException(403, "You can only edit steps of your own dances.")

        ranges = [(r.start_ms, r.end_ms) for r in body.steps]
        if not ranges:
            raise HTTPException(422, "Send at least one step.")
        if len(ranges) > MAX_EDITED_STEPS:
            raise HTTPException(422, f"A dance can have at most {MAX_EDITED_STEPS} steps.")
        if ranges[0][0] < 0 or any(end - start < MIN_EDITED_STEP_MS for start, end in ranges):
            raise HTTPException(422, f"Every step must be at least {MIN_EDITED_STEP_MS / 1000:g} seconds long.")
        if any(a[1] != b[0] for a, b in zip(ranges, ranges[1:])):
            raise HTTPException(422, "Steps must follow each other with no gaps or overlaps.")

        video = find_saved_video(dance["video_path"] or "", settings.video_directory)
        pose_csv = settings.pose_results_directory / video.stem / "pose_data.csv"
        if not pose_csv.is_file():
            raise HTTPException(409, "The pose data for this dance is missing on the backend. Upload it again.")
        frames = load_pose_frames(pose_csv)
        add_motion_features(frames)
        try:
            steps = steps_from_ranges(frames, ranges)
        except ValueError as error:
            raise HTTPException(422, str(error))
        try:
            sources = [r.source for r in body.steps] if any("source" in r.model_fields_set for r in body.steps) else None
            store.update_steps(dance_id, steps, frames, sources=sources, saved_count=body.saved_count)
        except (StepsChangedError, StepInUseError) as error:
            raise HTTPException(409, str(error))
        except SupabaseError as error:
            raise HTTPException(502, str(error))
        return {"steps": [{k: step[k] for k in StepResponse.model_fields} for step in steps]}

    @app.post("/analyze")
    def analyze(
        practice: UploadFile = File(...),
        reference: UploadFile | None = File(None),
        reference_video: str | None = Form(None),
        step_start_ms: int | None = Form(None),
        step_end_ms: int | None = Form(None),
        practice_start_ms: int | None = Form(None),
        practice_end_ms: int | None = Form(None),
        practice_mirrored: bool = Form(False),
    ) -> dict:
        """Scores the practice video against the reference with Satwik's DTW comparison (dtw_compare.py).

        The reference is either an uploaded file or the `filename` POST /reference-videos returned for a
        YouTube link (its saved pose data is reused). step_start_ms/step_end_ms limit the reference to one
        tutorial step, so a recording of just that step gets a fair score. practice_start_ms/practice_end_ms
        (both or neither) trim the take exactly as on the saved-step route; without them the whole take
        is scored."""
        boundaries = step_boundaries(step_start_ms, step_end_ms)
        try:
            trim = practice_interval(practice_start_ms, practice_end_ms)
        except TrimError as error:
            raise HTTPException(422, str(error)) from error
        if (reference is None) == (reference_video is None):
            raise HTTPException(
                422, "Send exactly one of 'reference' (a video file) or 'reference_video' "
                "(a filename from /reference-videos).",
            )
        saved_reference = (
            find_saved_video(reference_video, settings.video_directory)
            if reference_video is not None else None
        )
        session_id = uuid.uuid4().hex
        session_dir = UPLOAD_DIR / session_id
        session_dir.mkdir(parents=True)
        try:
            reference_path = original_reference = saved_reference or save_upload(reference, session_dir, "reference")
            practice_path = original_practice = save_upload(practice, session_dir, "practice")
        except HTTPException:
            shutil.rmtree(session_dir, ignore_errors=True)
            raise
        model, timeout = settings.pose_model_path, settings.pose_processing_timeout_seconds
        # The trim is checked against the take before any pose extraction runs.
        practice_path = normalize_for_analysis(practice_path, settings)
        practice_bounds = trim_bounds(trim, practice_path)
        if saved_reference is not None:
            # Pose data from the YouTube import; re-extract older caches without scoring coordinates.
            reference_dir = settings.pose_results_directory / saved_reference.stem
            reference_csv = reference_dir / "pose_data.csv"
            if not _csv_has_scoring_columns(reference_csv):
                reference_csv = pose_runner(saved_reference, reference_dir, model, timeout).data_path
        else:
            reference_path = normalize_for_analysis(reference_path, settings)
            reference_csv = extract_poses(original_reference, reference_path, session_dir / "reference_pose")
        practice_csv = extract_poses(original_practice, practice_path, session_dir / "practice_pose")
        analysis_csv = (mirror_pose_csv(practice_csv, session_dir / "practice_pose_mirrored.csv")
                        if practice_mirrored else practice_csv)
        try:
            result = compare_csv(reference_csv, analysis_csv, include_timing=True, **boundaries, **practice_bounds)
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        add_review_media(result, reference_path, reference_csv, boundaries, practice_path, practice_csv,
                         practice_bounds, practice_mirrored)
        finish_assessment(result, practice_mirrored)
        # The response shape must match AnalysisResult in frontend/src/api/types.ts.
        return {"sessionId": session_id, **result}

    def extract_poses(original: Path, video: Path, out_dir: Path) -> Path:
        """Raw pose CSV for an uploaded clip. With a cache, identical original bytes under the same
        extraction version reuse the first accepted extraction; trim, mirror and scoring still
        run per attempt on the copy in this session's folder."""
        model, timeout = settings.pose_model_path, settings.pose_processing_timeout_seconds
        if pose_cache is None:
            return pose_runner(video, out_dir, model, timeout).data_path
        data, _ = pose_cache.extract(original, out_dir / "pose_data.csv",
                                     lambda work: pose_runner(video, work, model, timeout).data_path)
        return data

    def trim_bounds(trim: tuple[int, int] | None, practice_path: Path) -> dict:
        """compare_csv/review bounds (seconds) for a validated trim, checked against the take's length."""
        if trim is None:
            return {}
        try:
            start, end = check_interval_in_media(trim, practice_duration_ms(practice_path))
        except TrimError as error:
            raise HTTPException(422, str(error)) from error
        return {"practice_start": start / 1000, "practice_end": end / 1000}

    def finish_assessment(result: dict, mirrored: bool) -> None:
        """Anatomical sides, coaching cues and the mastery status. Never changes a score."""
        orient_to_learner(result, mirrored)
        add_coaching(result, coach)
        if result.get("masteryEligible") is False:
            result["assessmentStatus"] = "movement_only"
            result["assessmentReason"] = NOT_ELIGIBLE_REASON

    def add_review_media(result: dict, reference_video: Path, reference_csv: Path, boundaries: dict,
                         practice_video: Path, practice_csv: Path, practice_bounds: dict, mirrored: bool) -> None:
        """Additive review data. A failure here never affects the score or the saved attempt."""
        result["practiceMirrored"] = bool(mirrored)
        result["evaluatedInterval"] = ({"startMs": round(practice_bounds["practice_start"] * 1000),
                                        "endMs": round(practice_bounds["practice_end"] * 1000)}
                                       if practice_bounds else None)
        try:
            result["poseTracks"] = {
                "tutorial": practice_media.pose_track(
                    reference_csv, *practice_media.display_size(reference_video),
                    start_s=boundaries.get("reference_start"), end_s=boundaries.get("reference_end")),
                "recording": practice_media.pose_track(
                    practice_csv, *practice_media.display_size(practice_video),
                    start_s=practice_bounds.get("practice_start"), end_s=practice_bounds.get("practice_end"),
                    mirrored=mirrored),
            }
        except Exception:
            logger.warning("Pose tracks for the review player could not be prepared", exc_info=True)

    # --- mirrored take previews ------------------------------------------------------

    def preview_dir() -> Path:
        return UPLOAD_DIR / "previews"

    def sweep_previews() -> None:
        """Remove previews older than PREVIEW_TTL_SECONDS."""
        folder = preview_dir()
        if not folder.is_dir():
            return
        cutoff = time.time() - PREVIEW_TTL_SECONDS
        for path in folder.iterdir():
            try:
                if path.stat().st_mtime < cutoff:
                    shutil.rmtree(path) if path.is_dir() else path.unlink()
            except OSError:
                pass

    @app.post("/practice-previews", status_code=201)
    def create_practice_preview(practice: UploadFile = File(...)) -> dict:
        """A temporary left-right flipped MP4 of a take, for the mirrored attempt preview.

        Uses the upload limits and validation of /analyze. The file expires after
        PREVIEW_TTL_SECONDS and can be removed sooner with DELETE."""
        sweep_previews()
        preview_id = uuid.uuid4().hex
        work = UPLOAD_DIR / "previews" / f"{preview_id}-work"
        work.mkdir(parents=True)
        try:
            source = save_upload(practice, work, "practice")
            destination = preview_dir() / f"{preview_id}.mp4"
            practice_media.make_mirrored_preview(source, destination, settings)
        except Exception:
            (preview_dir() / f"{preview_id}.mp4").unlink(missing_ok=True)
            raise
        finally:
            shutil.rmtree(work, ignore_errors=True)
        return {"id": preview_id, "url": f"/practice-previews/{preview_id}.mp4",
                "expiresInSeconds": PREVIEW_TTL_SECONDS}

    @app.get("/practice-previews/{name}")
    def practice_preview_file(name: str):
        if not PREVIEW_NAME.fullmatch(name) or not (preview_dir() / name).is_file():
            raise HTTPException(404, "That preview has expired. Turn mirroring off and on again.")
        return FileResponse(preview_dir() / name, media_type="video/mp4")

    @app.delete("/practice-previews/{preview_id}", status_code=204)
    def delete_practice_preview(preview_id: str) -> None:
        if not re.fullmatch(r"[0-9a-f]{32}", preview_id):
            raise HTTPException(404, "Unknown preview.")
        (preview_dir() / f"{preview_id}.mp4").unlink(missing_ok=True)

    return app


def default_pose_cache(settings: Settings) -> PoseCache:
    import os
    script = Path(__file__).resolve().parents[1] / "pose_extraction.py"
    version = extraction_version(script, settings.pose_model_path, target_fps=settings.target_fps,
                                 max_width=settings.max_frame_width, max_height=settings.max_frame_height)
    try:
        days = float(os.getenv("STEPSYNC_POSE_CACHE_TTL_DAYS", "14"))
    except ValueError:
        days = 14.0
    return PoseCache(settings.data_directory / "pose-cache", version, ttl_seconds=max(0.0, days) * 86400)


def _csv_has_scoring_columns(path: Path) -> bool:
    """Recognize cached CSVs the scoring pipeline can read."""
    try:
        with path.open(newline="", encoding="utf-8-sig") as stream:
            columns = set(next(csv.reader(stream), ()))
    except (OSError, UnicodeError, csv.Error):
        return False
    return {"timestamp_ms", "landmark_id"} <= columns and (
        {"hip_relative_x_norm", "hip_relative_y_norm"} <= columns
        or {"world_x", "world_y", "world_z"} <= columns
    )


def save_to_supabase(store, data_path: Path, url: str, title: str, saved: Path, metadata, authorization) -> dict:
    """Split the dance into steps and store keypoints, features and steps.

    Never fails the import: Supabase problems are reported in the response instead.
    """
    try:
        frames = load_pose_frames(data_path)
        add_motion_features(frames)
        steps = segment_steps(frames)
    except Exception:
        logger.exception("Could not read pose data from %s", data_path)
        return {"supabase_status": "failed", "supabase_error": "Couldn't read the pose data. Check the backend logs."}

    step_info = [{k: step[k] for k in StepResponse.model_fields} for step in steps]
    if store is None:
        return {"steps": step_info, "supabase_status": "not_configured", "supabase_error": (
            "The backend isn't connected to Supabase. Set STEPSYNC_SUPABASE_URL and "
            "STEPSYNC_SUPABASE_SECRET_KEY in backend/.env and restart it."
        )}
    try:
        owner_id = None
        if authorization and authorization.lower().startswith("bearer "):
            owner_id = store.user_id_for_token(authorization[7:].strip())
        if owner_id is None:
            return {"steps": step_info, "supabase_status": "failed",
                    "supabase_error": "Log in to save dances to Supabase; every dance needs an owner."}
        dance = {
            "owner_id": owner_id, "title": unique_title(store, owner_id, title or saved.stem), "source_url": url,
            "video_path": saved.name,  # the name /analyze accepts as reference_video
            "duration_ms": round(metadata.duration_seconds * 1000), "status": "ready",
        }
        dance_id = store.save_dance(dance, frames, steps)
        return {"steps": step_info, "supabase_status": "saved", "supabase_dance_id": dance_id,
                "frames_saved": len(frames)}
    except SupabaseError as error:
        return {"steps": step_info, "supabase_status": "failed", "supabase_error": str(error)}
    except Exception:
        logger.exception("Saving to Supabase failed")
        return {"steps": step_info, "supabase_status": "failed",
                "supabase_error": "Saving to Supabase failed unexpectedly. Check the backend logs."}


def unique_title(store, owner_id: str, title: str) -> str:
    """The title, or "title (2)", "(3)"... if the user already has a dance with that name.

    Names the user typed are checked (and rejected) before the download; this catches the rest,
    like a YouTube title used when no name was given."""
    taken = {title_key(t) for t in store.dance_titles(owner_id)}
    candidate, number = title, 2
    while title_key(candidate) in taken:
        candidate, number = f"{title} ({number})", number + 1
    return candidate


def find_saved_video(name: str, directory: Path) -> Path:
    """Look up a video saved by /reference-videos. Only a bare filename is accepted,
    never a path, so a client can't point the server at other files."""
    if not name or name in {".", ".."} or Path(name).name != name or "\\" in name:
        raise HTTPException(400, "reference_video must be a filename returned by /reference-videos.")
    directory = directory.resolve()
    path = (directory / name).resolve()
    if path.parent != directory or not path.is_file():
        raise HTTPException(404, "That reference video was not found on the server. Import the link again.")
    return path


def save_upload(upload: UploadFile, folder: Path, stem: str) -> Path:
    suffix = Path(upload.filename or "").suffix.lower()
    is_video = (upload.content_type or "").startswith("video/") or suffix in UPLOAD_SUFFIXES
    if not is_video:
        raise HTTPException(415, f"{stem} must be a video file, got {upload.content_type}.")

    path = folder / f"{stem}{suffix if suffix in UPLOAD_SUFFIXES else '.mp4'}"
    written = 0
    with path.open("wb") as out:
        while chunk := upload.file.read(1024 * 1024):
            written += len(chunk)
            if written > MAX_UPLOAD_BYTES:
                raise HTTPException(413, f"{stem} video is larger than 300 MB.")
            out.write(chunk)
    if written == 0:
        raise HTTPException(400, f"{stem} video is empty.")
    return path


MIN_SCORED_STEP_MS = 500
NOT_ELIGIBLE_REASON = ("Timing couldn't be measured for this take, so it shows a movement-only score and "
                       "doesn't count toward mastery. Record again with your whole body in view.")
PREVIEW_TTL_SECONDS = 30 * 60
PREVIEW_NAME = re.compile(r"[0-9a-f]{32}\.mp4")


def practice_duration_ms(path: Path) -> float:
    """Length of an uploaded take, for checking its trim bounds."""
    return practice_media.media_duration_ms(path)


def step_boundaries(start_ms: int | None, end_ms: int | None) -> dict:
    """Reference time range (seconds) for compare_csv; empty when the whole dance is scored."""
    if start_ms is None and end_ms is None:
        return {}
    if start_ms is None or end_ms is None or start_ms < 0 or end_ms <= start_ms:
        raise HTTPException(422, "Send both step_start_ms and step_end_ms, with the end after the start.")
    if end_ms - start_ms < MIN_SCORED_STEP_MS:
        raise HTTPException(422, "This step is too short to score (under 0.5 s). Merge it with a neighbour in Edit.")
    return {"reference_start": start_ms / 1000, "reference_end": end_ms / 1000}


# Resolve the backend file independently of the directory Uvicorn was launched from.
load_dotenv(Path(__file__).resolve().parents[1] / ".env")
app = create_app()
