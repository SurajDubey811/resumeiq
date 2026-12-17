import pytest
from fastapi.testclient import TestClient
from pathlib import Path
from app.main import app, resolve_spa_file

client = TestClient(app)

def test_fastapi_serves_frontend_spa():
    # Calling root "/" should serve the built React index.html
    response = client.get("/")
    assert response.status_code == 200
    assert "ResumeIQ" in response.text
    assert 'id="root"' in response.text

def test_fastapi_serves_api_health():
    # Calling /api/health still hits the API correctly
    response = client.get("/api/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "healthy"


def test_spa_path_traversal_blocked(tmp_path):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("ResumeIQ")
    secret = tmp_path / "secret.txt"
    secret.write_text("secret")
    assert resolve_spa_file(dist, "../secret.txt") is None
    assert resolve_spa_file(dist, "../../etc/passwd") is None
    assert resolve_spa_file(dist, "index.html") == (dist / "index.html").resolve()
    assert resolve_spa_file(dist, "missing.js") is None
