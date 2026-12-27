"""Repository-level generated-artifact consistency checks."""

import json
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[3]


def test_vendored_metrics_schema_matches_source():
    source = REPO_ROOT / "schemas" / "metrics_schema.json"
    vendored = REPO_ROOT / "hub" / "ui" / "src" / "lib" / "metrics-schema.json"
    assert source.read_bytes() == vendored.read_bytes(), (
        "hub/ui/src/lib/metrics-schema.json is out of sync with "
        "schemas/metrics_schema.json"
    )


def test_openapi_snapshot_matches_live_app():
    from app.main import app

    snapshot_path = REPO_ROOT / "hub" / "ui" / "openapi.json"
    snapshot = json.loads(snapshot_path.read_text(encoding="utf-8"))
    assert app.openapi() == snapshot, (
        "hub/ui/openapi.json is out of sync with FastAPI app.openapi()"
    )
