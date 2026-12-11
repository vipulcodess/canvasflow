"""Integration tests for /api/files Cloudflare R2 upload and presigned URL endpoints."""

from __future__ import annotations

from collections.abc import Callable
from urllib.parse import urlparse

import httpx
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.storage import R2Client


def _make_r2_mock_client(store: dict[str, tuple[bytes, str]]) -> tuple[R2Client, httpx.AsyncClient]:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET" and request.url.params.get("list-type") == "2":
            prefix = request.url.params.get("prefix", "")
            items_xml = "".join(
                f"<Contents><Key>{k}</Key><ETag>\"etag-{i}\"</ETag>"
                f"<Size>{len(v[0])}</Size><LastModified>2026-12-11T11:00:00Z</LastModified></Contents>"
                for i, (k, v) in enumerate(store.items())
                if k.startswith(prefix)
            )
            return httpx.Response(
                200,
                content=(
                    '<?xml version="1.0" encoding="UTF-8"?>'
                    '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
                    f"{items_xml}</ListBucketResult>"
                ).encode(),
            )

        key = request.url.path.split("/", 2)[2]
        if request.method == "PUT":
            store[key] = (request.content, request.headers.get("content-type", "text/plain"))
            return httpx.Response(200, headers={"ETag": '"mock-etag-1"'})
        if request.method == "HEAD":
            if key not in store:
                return httpx.Response(404)
            data, ctype = store[key]
            return httpx.Response(
                200,
                headers={
                    "Content-Length": str(len(data)),
                    "Content-Type": ctype,
                    "ETag": '"mock-etag-1"',
                },
            )
        if request.method == "GET":
            if key not in store:
                return httpx.Response(404)
            data, ctype = store[key]
            return httpx.Response(200, content=data, headers={"Content-Type": ctype})
        if request.method == "DELETE":
            store.pop(key, None)
            return httpx.Response(204)
        return httpx.Response(405)

    http_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    r2 = R2Client(
        account_id="acct-demo",
        access_key_id="AKIA_DEMO",
        secret_access_key="SECRET_DEMO",
        bucket_name="canvasflow-context",
        http_client=http_client,
    )
    return r2, http_client


def test_files_endpoints_require_authentication(client: TestClient) -> None:
    response = client.post("/api/files/presign", json={"filename": "data.csv"})
    assert response.status_code == 401


def test_files_endpoints_return_503_when_r2_not_configured(
    api_settings: Settings,
    token_factory: Callable[..., str],
) -> None:
    app = create_app(settings=api_settings, r2_client=R2Client())
    test_client = TestClient(app)
    token = token_factory()

    response = test_client.post(
        "/api/files/presign",
        headers={"Authorization": f"Bearer {token}"},
        json={"filename": "data.csv"},
    )
    assert response.status_code == 503
    assert "not configured" in response.json()["detail"].lower()


def test_presign_upload_url_scopes_to_org_and_validates_file_type(
    api_settings: Settings,
    token_factory: Callable[..., str],
) -> None:
    store: dict[str, tuple[bytes, str]] = {}
    r2, _ = _make_r2_mock_client(store)
    app = create_app(settings=api_settings, r2_client=r2)
    test_client = TestClient(app)
    token = token_factory(org_id="org_team_99", sub="user_1")

    ok = test_client.post(
        "/api/files/presign",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "filename": "sales.csv",
            "contentType": "text/csv",
            "sizeBytes": 1024,
            "workspaceId": "q4-analysis",
            "expiresIn": 300,
        },
    )
    assert ok.status_code == 200
    body = ok.json()
    assert body["method"] == "PUT"
    assert body["workspaceId"] == "q4-analysis"
    assert body["key"].startswith("workspaces/org_team_99/q4-analysis/")
    assert body["key"].endswith("-sales.csv")
    assert body["expiresIn"] == 300
    assert body["headers"] == {"Content-Type": "text/csv"}

    parsed_url = urlparse(body["uploadUrl"])
    assert parsed_url.netloc == "acct-demo.r2.cloudflarestorage.com"
    assert "X-Amz-Signature=" in parsed_url.query

    bad_ext = test_client.post(
        "/api/files/presign",
        headers={"Authorization": f"Bearer {token}"},
        json={"filename": "payload.exe"},
    )
    assert bad_ext.status_code == 415

    too_big = test_client.post(
        "/api/files/presign",
        headers={"Authorization": f"Bearer {token}"},
        json={"filename": "huge.csv", "sizeBytes": 99_000_000},
    )
    assert too_big.status_code == 413


def test_upload_list_presign_download_and_delete_roundtrip(
    api_settings: Settings,
    token_factory: Callable[..., str],
) -> None:
    store: dict[str, tuple[bytes, str]] = {}
    r2, _ = _make_r2_mock_client(store)
    app = create_app(settings=api_settings, r2_client=r2)
    test_client = TestClient(app)

    org_token = token_factory(org_id="org_alpha", sub="user_a")
    other_token = token_factory(org_id="org_beta", sub="user_b")

    # 1. Upload Markdown context file
    upload_resp = test_client.post(
        "/api/files/upload",
        headers={"Authorization": f"Bearer {org_token}"},
        data={"workspaceId": "sprint-review"},
        files={"file": ("notes.md", b"# Sprint Notes\n- Latency dropped 20%\n", "text/markdown")},
    )
    assert upload_resp.status_code == 201
    uploaded = upload_resp.json()
    assert uploaded["filename"] == "notes.md"
    assert uploaded["extension"] == ".md"
    assert uploaded["workspaceId"] == "sprint-review"
    assert uploaded["etag"] == "mock-etag-1"
    assert uploaded["key"] in store
    assert "X-Amz-Signature=" in uploaded["downloadUrl"]
    assert "# Sprint Notes" in uploaded["preview"]

    # 2. List files in workspace
    list_resp = test_client.get(
        "/api/files?workspaceId=sprint-review",
        headers={"Authorization": f"Bearer {org_token}"},
    )
    assert list_resp.status_code == 200
    listed = list_resp.json()
    assert listed["tenantId"] == "org_alpha"
    assert len(listed["files"]) == 1
    assert listed["files"][0]["key"] == uploaded["key"]
    assert listed["files"][0]["filename"] == "notes.md"

    # 3. Presign download for owner succeeds; cross-tenant is 403
    dl_ok = test_client.post(
        "/api/files/presign-download",
        headers={"Authorization": f"Bearer {org_token}"},
        json={"key": uploaded["key"], "expiresIn": 120},
    )
    assert dl_ok.status_code == 200
    assert dl_ok.json()["sizeBytes"] == uploaded["sizeBytes"]
    assert "X-Amz-Signature=" in dl_ok.json()["downloadUrl"]

    dl_forbidden = test_client.post(
        "/api/files/presign-download",
        headers={"Authorization": f"Bearer {other_token}"},
        json={"key": uploaded["key"]},
    )
    assert dl_forbidden.status_code == 403

    # 4. Delete file
    del_forbidden = test_client.delete(
        "/api/files",
        params={"key": uploaded["key"]},
        headers={"Authorization": f"Bearer {other_token}"},
    )
    assert del_forbidden.status_code == 403

    del_ok = test_client.delete(
        "/api/files",
        params={"key": uploaded["key"]},
        headers={"Authorization": f"Bearer {org_token}"},
    )
    assert del_ok.status_code == 200
    assert del_ok.json() == {"key": uploaded["key"], "deleted": True}
    assert uploaded["key"] not in store


def test_upload_rejects_invalid_json_file(
    api_settings: Settings,
    token_factory: Callable[..., str],
) -> None:
    store: dict[str, tuple[bytes, str]] = {}
    r2, _ = _make_r2_mock_client(store)
    app = create_app(settings=api_settings, r2_client=r2)
    test_client = TestClient(app)
    token = token_factory(org_id=None, sub="user_personal")

    resp = test_client.post(
        "/api/files/upload",
        headers={"Authorization": f"Bearer {token}"},
        files={"file": ("broken.json", b"{bad json", "application/json")},
    )
    assert resp.status_code == 400
    assert "Invalid JSON" in resp.json()["detail"]
