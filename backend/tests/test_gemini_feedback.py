import copy
import json

import httpx
import pytest

from app.gemini_feedback import add_gemini_feedback


def provider_result(corrections=None, text=None):
    return {'status': 'completed', 'steps': [{'type': 'model_output', 'content': [
        {'type': 'text', 'text': text if text is not None else json.dumps({'corrections': corrections})}]}]}


def example():
    return {'issues': [{'id': '1', 'practiceTime': 1.1, 'referenceTime': 11.1, 'timeDelta': 0,
                        'measurements': [{'joint': 'left knee', 'referenceAngle': 90, 'practiceAngle': 130,
                                          'differenceDegrees': 40}],
                        'feedback': 'Measured knee difference.', 'feedbackSource': 'measurements'}]}


def test_no_key_is_explicit_and_does_not_call_gemini():
    result = add_gemini_feedback(example())
    assert result['feedbackStatus'] == 'not_configured'
    assert result['issues'][0]['feedback'] == 'Measured knee difference.'


def test_temporary_overload_is_retried(monkeypatch):
    monkeypatch.setenv('GEMINI_API_KEY', 'test-key-not-a-real-secret')
    monkeypatch.setattr('app.gemini_feedback.time.sleep', lambda _: None)
    calls = []
    def handler(request):
        calls.append(request)
        if len(calls) == 1:
            return httpx.Response(503)
        return httpx.Response(200, json=provider_result([{'id': '1', 'feedback': 'Bend your left knee to match the tutorial.'}]))
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        result = add_gemini_feedback(example(), client)
    assert len(calls) == 2 and result['feedbackStatus'] == 'gemini'


def test_retries_stop_after_three_overloaded_requests(monkeypatch):
    monkeypatch.setenv('GEMINI_API_KEY', 'test-key-not-a-real-secret')
    monkeypatch.setattr('app.gemini_feedback.time.sleep', lambda _: None)
    calls = []
    def handler(request):
        calls.append(request)
        return httpx.Response(503)
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        result = add_gemini_feedback(example(), client)
    assert len(calls) == 3 and result['feedbackStatus'] == 'unavailable'


def test_gemini_receives_this_attempts_measurements_and_changes_only_text(monkeypatch):
    monkeypatch.setenv('GEMINI_API_KEY', 'test-key-not-a-real-secret')
    original = example()
    def handler(request):
        assert request.headers['x-goog-api-key'] == 'test-key-not-a-real-secret'
        body = json.loads(request.content)
        assert request.url.path == '/v1beta/interactions'
        assert body['response_format']['mime_type'] == 'application/json'
        prompt = body['input']
        assert 'left knee' in prompt and '130' in prompt and '11.1' in prompt
        assert 'video' not in json.dumps(json.loads(prompt.split('instructions:\n')[1]))
        return httpx.Response(200, json=provider_result([{'id': '1', 'feedback': 'Bend your left knee more to match the tutorial.'}]))
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        result = add_gemini_feedback(copy.deepcopy(original), client)
    assert result['feedbackStatus'] == 'gemini'
    assert result['issues'][0]['feedbackSource'] == 'gemini'
    for key in ['id', 'referenceTime', 'practiceTime', 'timeDelta', 'measurements']:
        assert result['issues'][0][key] == original['issues'][0][key]


@pytest.mark.parametrize('kind', ['http', 'invalid_json', 'wrong_id', 'duplicate_id'])
def test_provider_failure_keeps_honest_measured_feedback(monkeypatch, kind):
    monkeypatch.setenv('GEMINI_API_KEY', 'test-key-not-a-real-secret')
    def handler(request):
        if kind == 'http':
            return httpx.Response(429)
        corrections = [{'id': 'wrong' if kind == 'wrong_id' else '1', 'feedback': 'Text'}]
        if kind == 'duplicate_id':
            corrections *= 2
        return httpx.Response(200, json=provider_result(corrections, text='not JSON' if kind == 'invalid_json' else None))
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        result = add_gemini_feedback(example(), client)
    assert result['feedbackStatus'] == 'unavailable'
    assert result['issues'][0]['feedback'] == 'Measured knee difference.'
    assert result['issues'][0]['feedbackSource'] == 'measurements'
