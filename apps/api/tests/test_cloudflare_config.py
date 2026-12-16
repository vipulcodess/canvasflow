"""Tests for Cloudflare D1/R2 Wrangler manifest and API container configuration."""

from __future__ import annotations

import json
import re
from pathlib import Path

API_ROOT = Path(__file__).resolve().parents[1]


def _parse_jsonc(raw: str) -> dict[str, object]:
    without_block = re.sub(r"/\*[\s\S]*?\*/", "", raw)
    without_lines = re.sub(r"^\s*//.*$", "", without_block, flags=re.MULTILINE)
    parsed = json.loads(without_lines)
    assert isinstance(parsed, dict)
    return parsed


def test_api_wrangler_config_defines_d1_migrations_and_r2_bucket() -> None:
    wrangler_path = API_ROOT / "wrangler.jsonc"
    assert wrangler_path.is_file()

    config = _parse_jsonc(wrangler_path.read_text(encoding="utf-8"))
    assert config["name"] == "canvasflow-api-resources"

    d1_list = config["d1_databases"]
    assert isinstance(d1_list, list) and len(d1_list) == 1
    d1 = d1_list[0]
    assert d1["binding"] == "DB"
    assert d1["database_name"] == "canvasflow-sessions"
    migrations_dir = API_ROOT / str(d1["migrations_dir"])
    assert migrations_dir.is_dir()
    assert (migrations_dir / "001_workspace_sessions.sql").is_file()

    r2_list = config["r2_buckets"]
    assert isinstance(r2_list, list) and len(r2_list) == 1
    assert r2_list[0]["binding"] == "CONTEXT_BUCKET"
    assert r2_list[0]["bucket_name"] == "canvasflow-context"


def test_api_dockerfile_targets_fastapi_entrypoint() -> None:
    dockerfile = (API_ROOT / "Dockerfile").read_text(encoding="utf-8")
    assert "packages/schemas/python" in dockerfile
    assert "uvicorn app.main:app" in dockerfile
    assert "EXPOSE 8000" in dockerfile
