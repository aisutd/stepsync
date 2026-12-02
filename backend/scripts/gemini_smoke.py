"""One live Gemini coaching request with synthetic, nonpersonal evidence.

    cd backend && python -m scripts.gemini_smoke

Loads backend/.env like the server does. Prints the model, the cue sources and techniques only;
never the key, the request or the response body. Exit code 0 only for source=gemini.
"""

import logging
import sys
from pathlib import Path

from dotenv import load_dotenv

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
load_dotenv(BACKEND / ".env")

from app.gemini_coach import GeminiCoach, add_coaching  # noqa: E402

SYNTHETIC = [{
    "id": "feedback-1", "code": "left_elbow_bend", "category": "position", "bodyPart": "left arm",
    "joints": [13], "referenceJoints": [13], "message": "synthetic", "referenceTime": 1.0, "practiceTime": 1.2,
    "referenceStart": .5, "referenceEnd": 1.5, "practiceStart": .9, "practiceEnd": 1.9, "severity": .8,
    "evidence": {"referenceValue": 90.0, "practiceValue": 130.0, "difference": 40.0, "units": "degrees",
                 "supportFraction": .8},
}, {
    "id": "feedback-2", "code": "pace_slow", "category": "timing", "bodyPart": "pace", "joints": [],
    "message": "synthetic", "referenceTime": 2.0, "practiceTime": 2.0, "referenceStart": 2.0, "referenceEnd": 3.0,
    "practiceStart": 2.0, "practiceEnd": 3.5, "severity": .5, "evidence": {"durationRatio": 1.5},
}]


def main() -> int:
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    coach = GeminiCoach.from_env()
    if coach.config is None:
        print("GEMINI_API_KEY is not set in backend/.env or the environment; nothing sent.")
        return 2
    result = {"annotations": SYNTHETIC, "timing": {"status": "ok", "score": 70}}
    add_coaching(result, coach)
    sources = sorted({c["source"] for c in result["coachingCues"]})
    print(f"model={coach.config.model} cues={len(result['coachingCues'])} source={','.join(sources)} "
          f"techniques={[c['technique'] for c in result['coachingCues']]}")
    return 0 if sources == ["gemini"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
