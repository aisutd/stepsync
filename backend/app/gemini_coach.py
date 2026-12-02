"""Coaching cues for a scored attempt: server-authored facts, optionally a Gemini-chosen drill.

The backend owns every fact a cue states: the learner's anatomical side, the correction direction,
the measured and target values, and the practice/tutorial times. Those come from the scorer's
annotations and their evidence. Gemini only picks one rehearsal technique per selected issue from
a fixed list (freeze-and-match, slow entry/exit, loop the measured interval). The drill text is then
composed here from that checked choice, so the model can never introduce an opposite direction, a
wrong side, an invented time or a diagnosis.

Rules-based cues are built and attached BEFORE the provider is called, so nothing the provider
does can remove them. Gemini's reply must echo each issue's id, body part and direction exactly.
Any unknown, missing or duplicate id, mismatched side or direction, disallowed technique, malformed
envelope or JSON (including a top-level [] or null), blocked or truncated reply, timeout, HTTP error
or unexpected exception discards the whole reply and the rules cues stay (source="rules"). Only a
reply that passes every check replaces them, labelled "gemini". At most one request per assessment;
none without a key or without an eligible finding.

Gemini receives only concise numeric evidence: no video, images, raw poses, or account/session ids.
Configure with GEMINI_API_KEY (backend only) and optionally GEMINI_MODEL (default
gemini-3.5-flash-lite) / GEMINI_TIMEOUT_SECONDS in backend/.env; restart the backend after changing
them. Flash-Lite requests use the JSON-schema structured output and the model's default (minimal)
thinking: no temperature and no thinkingBudget, which Gemini 3.x models deprecate. Logs never
contain the key, the request or the provider's response body.
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
from dataclasses import dataclass

import httpx

logger = logging.getLogger(__name__)

DEFAULT_MODEL = "gemini-3.5-flash-lite"
# Flash-family generateContent models only, e.g. gemini-3.5-flash-lite or gemini-2.5-flash.
SUPPORTED_MODEL = re.compile(r"gemini-[0-9][0-9.]*-flash(-lite)?(-preview)?(-latest|-[0-9]{3}|-[0-9]{2}-[0-9]{4})?")
DEFAULT_TIMEOUT_SECONDS = 8.0
MAX_TIMEOUT_SECONDS = 20.0
ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
MAX_CUES = 3

# Rehearsal techniques Gemini may choose from. Pace issues are about an interval, so the
# single-moment freeze isn't offered for them.
TECHNIQUES = ("freeze_and_match", "slow_entry_exit", "loop_interval")
ALLOWED = {"position": TECHNIQUES, "timing": ("slow_entry_exit", "loop_interval")}
DEFAULT_TECHNIQUE = {"position": "freeze_and_match", "timing": "loop_interval"}

# Correction direction per measurement, from delta = practice - tutorial (see feedback_events.py:
# angles grow as a joint straightens; image y grows downward; "width" grows outward).
_DIRECTIONS = {
    "elbow_bend": ("bend_more", "straighten_more"),
    "knee_bend": ("bend_more", "straighten_more"),
    "hand_height": ("raise", "lower"),
    "knee_height": ("raise", "lower"),
    "hand_width": ("closer_in", "farther_out"),
    "knee_width": ("closer_in", "farther_out"),
}
_PART = {"elbow_bend": "elbow", "knee_bend": "knee", "hand_height": "hand", "knee_height": "knee",
         "hand_width": "hand", "knee_width": "knee"}


@dataclass(frozen=True)
class GeminiConfig:
    api_key: str
    model: str = DEFAULT_MODEL
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS

    @classmethod
    def from_env(cls) -> "GeminiConfig | None":
        key = (os.getenv("GEMINI_API_KEY") or "").strip()
        if not key:
            return None
        model = (os.getenv("GEMINI_MODEL") or DEFAULT_MODEL).strip()
        if not SUPPORTED_MODEL.fullmatch(model):
            logger.warning("GEMINI_MODEL=%s isn't a supported Flash model; using %s", model, DEFAULT_MODEL)
            model = DEFAULT_MODEL
        try:
            timeout = float(os.getenv("GEMINI_TIMEOUT_SECONDS") or DEFAULT_TIMEOUT_SECONDS)
        except ValueError:
            timeout = DEFAULT_TIMEOUT_SECONDS
        if not math.isfinite(timeout) or timeout <= 0:
            timeout = DEFAULT_TIMEOUT_SECONDS
        return cls(key, model, min(timeout, MAX_TIMEOUT_SECONDS))


class GeminiCoach:
    """One bounded generateContent request per attempt; never raises."""

    def __init__(self, config: GeminiConfig | None, client: httpx.Client | None = None):
        self.config = config
        self.client = client

    @classmethod
    def from_env(cls) -> "GeminiCoach":
        return cls(GeminiConfig.from_env())

    def choose_techniques(self, facts: list[dict]) -> dict[str, str] | None:
        """{cue id: technique} validated against the facts, or None to fall back to the rules."""
        if not facts or self.config is None:
            return None
        body = request_body(facts)
        url = ENDPOINT.format(model=self.config.model)
        # The key goes in a header, never the URL, so it can't reach access logs.
        headers = {"x-goog-api-key": self.config.api_key, "Content-Type": "application/json"}
        try:
            client = self.client or httpx.Client()
            try:
                response = client.post(url, json=body, headers=headers, timeout=self.config.timeout_seconds)
            finally:
                if self.client is None:
                    client.close()
        except httpx.TimeoutException:
            logger.warning("Gemini coaching timed out; keeping rules-based cues")
            return None
        except httpx.HTTPError as error:
            logger.warning("Gemini coaching request failed (%s); keeping rules-based cues", type(error).__name__)
            return None
        except Exception as error:  # an unexpected client/transport failure must never reach the scorer
            logger.warning("Gemini coaching request raised %s; keeping rules-based cues", type(error).__name__)
            return None
        if response.status_code != 200:
            logger.warning("Gemini coaching returned HTTP %s; keeping rules-based cues", response.status_code)
            return None
        try:
            return validate_reply(_reply_text(response.json()), facts)
        except ReplyError as error:
            # Our own messages only: never the response body.
            logger.warning("Gemini coaching reply rejected (%s); keeping rules-based cues", error)
        except Exception as error:
            logger.warning("Gemini coaching reply rejected (%s); keeping rules-based cues", type(error).__name__)
        return None


SYSTEM_PROMPT = (
    "You help a dance learner rehearse corrections that were already measured. Each issue has a fixed "
    "id, bodyPart and direction decided by the measurement; copy them exactly and never change a side or "
    "direction. For each issue pick exactly one technique from its allowedTechniques: freeze_and_match "
    "(pause both clips at the matched moment and copy the tutorial shape), slow_entry_exit (play the "
    "interval at half speed and rehearse moving into and out of the position), loop_interval (loop the "
    "measured interval until the timing or shape is consistent). Prefer freeze_and_match for a large static "
    "shape difference, slow_entry_exit when the difference is in how a position is reached, and "
    "loop_interval for pace issues or brief moments. Return one entry per issue, each id once."
)


_PROMPT_KEYS = ("id", "category", "bodyPart", "direction", "measure", "evidence", "allowedTechniques",
                "practiceTime", "referenceTime", "practiceStart", "practiceEnd", "referenceStart", "referenceEnd")


def _prompt_fact(fact: dict) -> dict:
    """Only the measured facts of one selected issue: no video, poses, names or account ids."""
    return {k: fact[k] for k in _PROMPT_KEYS if k in fact}


def request_body(facts: list[dict]) -> dict:
    """The generateContent body. No temperature or thinkingBudget: Flash-Lite keeps its default
    (minimal) thinking, and the reply is constrained by a JSON schema."""
    return {
        "systemInstruction": {"parts": [{"text": SYSTEM_PROMPT}]},
        "contents": [{"role": "user", "parts": [{"text": json.dumps({"issues": [_prompt_fact(f) for f in facts]})}]}],
        "generationConfig": {
            "maxOutputTokens": 1024,
            "responseMimeType": "application/json",
            "responseJsonSchema": _schema(facts),
        },
    }


def _schema(facts: list[dict]) -> dict:
    ids = [f["id"] for f in facts]
    return {
        "type": "object", "required": ["cues"], "additionalProperties": False,
        "properties": {"cues": {"type": "array", "minItems": len(ids), "maxItems": len(ids), "items": {
            "type": "object", "required": ["id", "bodyPart", "direction", "technique"],
            "additionalProperties": False,
            "properties": {
                "id": {"type": "string", "enum": ids},
                "bodyPart": {"type": "string", "enum": sorted({f["bodyPart"] for f in facts})},
                "direction": {"type": "string", "enum": sorted({f["direction"] for f in facts})},
                "technique": {"type": "string", "enum": list(TECHNIQUES)},
            }}}},
    }


class ReplyError(ValueError):
    """A provider reply that can't be used. The message is ours and never contains the reply."""


def _reply_text(payload) -> str:
    """The answer text of a complete, unblocked first candidate (thought parts skipped)."""
    if not isinstance(payload, dict):
        raise ReplyError("envelope is not an object")
    feedback = payload.get("promptFeedback")
    if isinstance(feedback, dict) and feedback.get("blockReason"):
        raise ReplyError("prompt blocked")
    candidates = payload.get("candidates")
    if not isinstance(candidates, list) or not candidates or not isinstance(candidates[0], dict):
        raise ReplyError("no candidate")
    candidate = candidates[0]
    finish = candidate.get("finishReason")
    if finish != "STOP":
        raise ReplyError(f"finishReason {finish if isinstance(finish, str) else 'missing'}")
    content = candidate.get("content")
    parts = content.get("parts") if isinstance(content, dict) else None
    if not isinstance(parts, list) or not parts:
        raise ReplyError("no content parts")
    texts = []
    for part in parts:
        if not isinstance(part, dict):
            raise ReplyError("part is not an object")
        if part.get("thought") is True:
            continue
        text = part.get("text")
        if text is None:
            continue
        if not isinstance(text, str):
            raise ReplyError("part text is not a string")
        texts.append(text)
    text = "".join(texts).strip()
    if not text:
        raise ReplyError("empty reply")
    return text


def validate_reply(text: str, facts: list[dict]) -> dict[str, str]:
    """Every requested issue exactly once, side and direction echoed unchanged, an allowed technique each."""
    try:
        data = json.loads(text)
    except (TypeError, ValueError):
        raise ReplyError("reply is not JSON") from None
    if not isinstance(data, dict):
        raise ReplyError("reply is not an object")
    items = data.get("cues")
    if not isinstance(items, list):
        raise ReplyError("no cues list")
    by_id = {f["id"]: f for f in facts}
    chosen: dict[str, str] = {}
    for item in items:
        if not isinstance(item, dict):
            raise ReplyError("cue is not an object")
        cue_id = item.get("id")
        if not isinstance(cue_id, str) or cue_id not in by_id:
            raise ReplyError("unexpected id")
        if cue_id in chosen:
            raise ReplyError("repeated id")
        fact = by_id[cue_id]
        if item.get("bodyPart") != fact["bodyPart"]:
            raise ReplyError("wrong side or body part")
        if item.get("direction") != fact["direction"]:
            raise ReplyError("wrong direction")
        technique = item.get("technique")
        if not isinstance(technique, str) or technique not in fact["allowedTechniques"]:
            raise ReplyError("technique not allowed")
        chosen[cue_id] = technique
    if set(chosen) != set(by_id):
        raise ReplyError("missing ids")
    return chosen


# --- rules-based facts --------------------------------------------------------------------

def select_facts(annotations: list[dict], timing: dict | None) -> list[dict]:
    """Up to MAX_CUES measured issues, most severe first, one per learner body part."""
    timing_ok = bool(timing) and timing.get("status") == "ok" and timing.get("score") is not None
    facts, used = [], set()
    for event in sorted(annotations or [], key=lambda e: e.get("severity") or 0, reverse=True):
        fact = _fact(event, timing_ok)
        if fact is None or fact["bodyPart"] in used:
            continue
        used.add(fact["bodyPart"])
        facts.append(fact)
        if len(facts) == MAX_CUES:
            break
    for i, fact in enumerate(facts):
        fact["id"] = f"cue-{i + 1}"
    return facts


def _finite(*values) -> bool:
    return all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in values)


def _fact(event: dict, timing_ok: bool) -> dict | None:
    times = [event.get(k) for k in ("practiceTime", "referenceTime", "practiceStart", "practiceEnd",
                                     "referenceStart", "referenceEnd")]
    if not _finite(*times):
        return None
    common = {
        "annotationId": event.get("id"), "code": event.get("code"), "category": event.get("category"),
        "practiceTime": round(event["practiceTime"], 3), "referenceTime": round(event["referenceTime"], 3),
        "practiceStart": round(event["practiceStart"], 3), "practiceEnd": round(event["practiceEnd"], 3),
        "referenceStart": round(event["referenceStart"], 3), "referenceEnd": round(event["referenceEnd"], 3),
        "severity": round(float(event.get("severity") or 0), 3),
    }
    evidence = event.get("evidence") or {}
    if event.get("category") == "timing":
        # Pace is only coached from a resolved, measured timing result.
        if not timing_ok or event.get("code") not in ("pace_slow", "pace_fast"):
            return None
        practice_s = event["practiceEnd"] - event["practiceStart"]
        reference_s = event["referenceEnd"] - event["referenceStart"]
        if practice_s <= 0 or reference_s <= 0:
            return None
        slower = event["code"] == "pace_slow"
        if slower != (practice_s > reference_s):
            return None  # the label and the measured durations disagree: no supported direction
        ratio = practice_s / reference_s
        measured = {"practiceDurationSeconds": round(practice_s, 2), "tutorialDurationSeconds": round(reference_s, 2),
                    "durationRatio": round(ratio, 3), "durationDifferenceSeconds": round(practice_s - reference_s, 2),
                    "pace": "slower" if slower else "faster", "units": "seconds"}
        return {**common, "bodyPart": "pace", "direction": "speed_up" if slower else "slow_down",
                "measure": "duration", "evidence": measured, "allowedTechniques": list(ALLOWED["timing"]),
                "learnerJoints": [], "displayJoints": [], "referenceJoints": []}

    code = event.get("code") or ""
    side, _, kind = code.partition("_")
    if kind not in _DIRECTIONS:
        return None
    reference, practice, difference = (evidence.get(k) for k in ("referenceValue", "practiceValue", "difference"))
    if not _finite(reference, practice, difference) or difference == 0:
        return None
    body_part = event.get("learnerBodyPart") or event.get("bodyPart")
    if not isinstance(body_part, str) or not re.fullmatch(r"(left|right) (arm|leg)", body_part):
        return None
    direction = _DIRECTIONS[kind][0 if difference > 0 else 1]
    measured = {"practiceValue": practice, "tutorialValue": reference, "difference": difference,
                "units": evidence.get("units")}
    if _finite(evidence.get("supportFraction")):
        measured["supportFraction"] = evidence["supportFraction"]
    return {**common, "bodyPart": body_part, "direction": direction, "measure": kind,
            "evidence": measured, "allowedTechniques": list(ALLOWED["position"]),
            "learnerJoints": list(event.get("learnerJoints") or event.get("joints") or []),
            "displayJoints": list(event.get("displayJoints") or event.get("joints") or []),
            "referenceJoints": list(event.get("referenceJoints") or [])}


def _clock(seconds: float) -> str:
    return f"{seconds:.2f}s"


def observation(fact: dict) -> str:
    e = fact["evidence"]
    at = f"At recording {_clock(fact['practiceTime'])} (tutorial {_clock(fact['referenceTime'])}): "
    if fact["measure"] == "duration":
        return (f"From recording {_clock(fact['practiceStart'])} to {_clock(fact['practiceEnd'])} you took "
                f"{e['practiceDurationSeconds']:.2f}s; the tutorial's matching part ({_clock(fact['referenceStart'])}"
                f"–{_clock(fact['referenceEnd'])}) takes {e['tutorialDurationSeconds']:.2f}s, so you were "
                f"{abs(e['durationDifferenceSeconds']):.2f}s {e['pace']} (ratio {e['durationRatio']:.2f}).")
    side, limb = fact["bodyPart"].split(" ")
    part = _PART[fact["measure"]]
    if fact["measure"].endswith("bend"):
        return (f"{at}your {side} {part} measures {round(e['practiceValue'])}°; the tutorial's is "
                f"{round(e['tutorialValue'])}° ({round(abs(e['difference']))}° "
                f"{'straighter' if e['difference'] > 0 else 'more bent'}).")
    gap = f"{round(abs(e['difference']) * 100)}% of a torso length"
    if fact["measure"].endswith("height"):
        return f"{at}your {side} {part} is {gap} {'lower' if e['difference'] > 0 else 'higher'} than the tutorial's."
    return (f"{at}your {side} {part} is {gap} {'farther from' if e['difference'] > 0 else 'closer to'} "
            f"your body than the tutorial's.")


def correction(fact: dict) -> str:
    if fact["measure"] == "duration":
        return "speed up through this part" if fact["direction"] == "speed_up" else "slow down through this part"
    side = fact["bodyPart"].split(" ")[0]
    part = _PART[fact["measure"]]
    return {
        "bend_more": f"bend your {side} {part} more",
        "straighten_more": f"straighten your {side} {part} more",
        "raise": f"raise your {side} {part}",
        "lower": f"lower your {side} {part}",
        "closer_in": f"bring your {side} {part} closer to your body",
        "farther_out": f"move your {side} {part} farther out from your body",
    }[fact["direction"]]


def drill(fact: dict, technique: str) -> str:
    fix = correction(fact)
    rec = f"recording {_clock(fact['practiceStart'])}–{_clock(fact['practiceEnd'])}"
    tut = f"tutorial {_clock(fact['referenceStart'])}–{_clock(fact['referenceEnd'])}"
    if technique == "freeze_and_match":
        return (f"Fix: {fix[0].upper()}{fix[1:]}. Pause both clips at recording {_clock(fact['practiceTime'])} and "
                f"tutorial {_clock(fact['referenceTime'])}, hold the tutorial's shape, then play on.")
    if technique == "slow_entry_exit":
        return (f"Fix: {fix[0].upper()}{fix[1:]}. Play {rec} ({tut}) at half speed and rehearse moving into "
                f"and out of that moment, then return to full speed.")
    return (f"Fix: {fix[0].upper()}{fix[1:]}. Loop {rec} against {tut} until it feels consistent, "
            f"then play the whole step.")


def build_cues(facts: list[dict], techniques: dict[str, str] | None) -> list[dict]:
    cues = []
    for fact in facts:
        technique = (techniques or {}).get(fact["id"]) or DEFAULT_TECHNIQUE[fact["category"]]
        cues.append({
            "id": fact["id"], "practiceTime": fact["practiceTime"], "referenceTime": fact["referenceTime"],
            "bodyPart": fact["bodyPart"], "observation": observation(fact), "drill": drill(fact, technique),
            "source": "gemini" if techniques else "rules",
            "technique": technique, "correction": correction(fact), "direction": fact["direction"],
            "annotationId": fact["annotationId"], "code": fact["code"], "category": fact["category"],
            "practiceStart": fact["practiceStart"], "practiceEnd": fact["practiceEnd"],
            "referenceStart": fact["referenceStart"], "referenceEnd": fact["referenceEnd"],
            "evidence": fact["evidence"], "severity": fact["severity"],
            "learnerJoints": fact["learnerJoints"], "displayJoints": fact["displayJoints"],
            "referenceJoints": fact["referenceJoints"],
        })
    return cues


def add_coaching(result: dict, coach: "GeminiCoach | None") -> None:
    """Attach coachingCues to a scored result. Never raises and never touches the scores,
    annotations, side, mastery or progress.

    The rules cues are attached first. The provider is asked (at most once) only after that, and its
    choice replaces them only when the whole reply validated and every cue was rebuilt from it.
    """
    try:
        facts = select_facts(result.get("annotations") or [], result.get("timing"))
        result["coachingCues"] = build_cues(facts, None)
    except Exception:
        logger.exception("Coaching cues could not be prepared")
        result["coachingCues"] = []
        return
    if coach is None or not facts:
        return
    try:
        techniques = coach.choose_techniques([dict(f) for f in facts])
        if techniques:
            result["coachingCues"] = build_cues(facts, techniques)
    except Exception as error:
        logger.warning("Gemini coaching failed (%s); keeping rules-based cues", type(error).__name__)
