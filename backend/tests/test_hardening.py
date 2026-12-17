import pytest
from fastapi import HTTPException

from app.ai.gemini_provider import GEMINI_MODELS
from app.models.schemas import AnalyzeRequest
from app.utils.rate_limit import rate_limit


class _Client:
    host = "203.0.113.7"


class _Request:
    client = _Client()


def test_rate_limit_blocks_after_limit():
    dependency = rate_limit(3, "test-bucket")
    for _ in range(3):
        dependency(_Request())
    with pytest.raises(HTTPException) as exc:
        dependency(_Request())
    assert exc.value.status_code == 429
    assert "Retry-After" in exc.value.headers


def test_request_text_length_limits():
    with pytest.raises(ValueError):
        AnalyzeRequest(resume_text="x" * 200_001)
    with pytest.raises(ValueError):
        AnalyzeRequest(resume_text="ok", job_description="x" * 100_001)


def test_gemini_models_current():
    assert GEMINI_MODELS == ["gemini-4-hydrogen"]
    assert not any("flash" in model for model in GEMINI_MODELS)
