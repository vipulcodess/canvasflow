"""Unit tests for Cloudflare R2 SigV4 presigner, async S3 client, and file validation."""

from __future__ import annotations

import hashlib
import hmac
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from app.storage.r2 import (
    R2Client,
    R2ConfigError,
    R2NotFoundError,
    R2PermissionError,
    R2ValidationError,
    assert_tenant_object_key,
    build_workspace_object_key,
    validate_context_file,
)


def _expected_sigv4_signature(
    *,
    secret_key: str,
    method: str,
    canonical_uri: str,
    canonical_query: str,
    host: str,
    date_stamp: str,
    amz_date: str,
    region: str = "auto",
) -> str:
    canonical_request = "\n".join(
        [
            method,
            canonical_uri,
            canonical_query,
            f"host:{host}\n",
            "host",
            "UNSIGNED-PAYLOAD",
        ]
    )
    scope = f"{date_stamp}/{region}/s3/aws4_request"
    string_to_sign = "\n".join(
        [
            "AWS4-HMAC-SHA256",
            amz_date,
            scope,
            hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
        ]
    )
    k_date = hmac.new(f"AWS4{secret_key}".encode(), date_stamp.encode(), hashlib.sha256).digest()
    k_region = hmac.new(k_date, region.encode(), hashlib.sha256).digest()
    k_service = hmac.new(k_region, b"s3", hashlib.sha256).digest()
    k_signing = hmac.new(k_service, b"aws4_request", hashlib.sha256).digest()
    return hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()


def test_r2_presigned_put_and_get_urls_match_aws_sigv4() -> None:
    client = R2Client(
        account_id="acct123",
        access_key_id="AKIA_TEST_KEY",
        secret_access_key="secret_test_key_value",
        bucket_name="canvasflow-context",
        region="auto",
        presign_ttl_seconds=600,
    )
    fixed_now = datetime(2026, 12, 11, 10, 30, 0, tzinfo=UTC)
    key = "workspaces/org_1/ws_alpha/abc123def456-sales data.csv"

    result = client.create_presigned_url(
        method="PUT",
        key=key,
        content_type="text/csv",
        now=fixed_now,
    )

    assert result.method == "PUT"
    assert result.expires_in == 600
    assert result.headers == {"Content-Type": "text/csv"}

    parsed = urlparse(result.url)
    assert parsed.scheme == "https"
    assert parsed.netloc == "acct123.r2.cloudflarestorage.com"
    assert parsed.path == (
        "/canvasflow-context/workspaces/org_1/ws_alpha/abc123def456-sales%20data.csv"
    )

    params = parse_qs(parsed.query)
    assert params["X-Amz-Algorithm"] == ["AWS4-HMAC-SHA256"]
    assert params["X-Amz-Credential"] == ["AKIA_TEST_KEY/20261211/auto/s3/aws4_request"]
    assert params["X-Amz-Date"] == ["20261211T103000Z"]
    assert params["X-Amz-Expires"] == ["600"]
    assert params["X-Amz-SignedHeaders"] == ["host"]

    # Recompute signature independently from canonical query without X-Amz-Signature
    query_without_sig = "&".join(
        part for part in parsed.query.split("&") if not part.startswith("X-Amz-Signature=")
    )
    expected_sig = _expected_sigv4_signature(
        secret_key="secret_test_key_value",
        method="PUT",
        canonical_uri=parsed.path,
        canonical_query=query_without_sig,
        host="acct123.r2.cloudflarestorage.com",
        date_stamp="20261211",
        amz_date="20261211T103000Z",
    )
    assert params["X-Amz-Signature"] == [expected_sig]


def test_r2_client_requires_configuration() -> None:
    client = R2Client(account_id="acct123")
    assert client.is_configured is False
    with pytest.raises(R2ConfigError):
        client.create_presigned_url(method="GET", key="workspaces/u1/default/file.csv")


def test_validate_context_file_accepts_csv_json_and_markdown() -> None:
    csv_res = validate_context_file(
        filename="../../quarterly report.CSV",
        content_type="text/plain",
        content=b"quarter,revenue\nQ1,1200\n",
    )
    assert csv_res.safe_filename == "quarterly-report.csv"
    assert csv_res.extension == ".csv"
    assert csv_res.content_type == "text/csv"
    assert csv_res.size_bytes == 24

    json_res = validate_context_file(
        filename="metrics.json",
        content_type="application/json",
        content=b'{"latencyMs": 42}',
    )
    assert json_res.extension == ".json"
    assert json_res.content_type == "application/json"

    md_res = validate_context_file(
        filename="architecture.md",
        content_type="text/markdown",
        content=b"# Architecture\n- API\n",
    )
    assert md_res.extension == ".md"
    assert md_res.content_type == "text/markdown"


def test_validate_context_file_rejects_unsupported_and_malformed_inputs() -> None:
    with pytest.raises(R2ValidationError, match="Unsupported file type"):
        validate_context_file(filename="image.png", content=b"png")

    with pytest.raises(R2ValidationError, match="Invalid JSON"):
        validate_context_file(filename="bad.json", content=b"{not json")

    with pytest.raises(R2ValidationError, match="exceeds maximum"):
        validate_context_file(filename="big.csv", content=b"a,b\n1,2\n", max_bytes=5)

    with pytest.raises(R2ValidationError, match="empty"):
        validate_context_file(filename="empty.md", content=b"")


def test_tenant_object_key_scoping_prevents_traversal() -> None:
    key, file_id, workspace_id = build_workspace_object_key(
        tenant_id="org_acme",
        workspace_id="sprint-1",
        filename="../notes.md",
    )
    assert workspace_id == "sprint-1"
    assert key == f"workspaces/org_acme/sprint-1/{file_id}-notes.md"
    assert assert_tenant_object_key(key, "org_acme") == key

    with pytest.raises(R2PermissionError):
        assert_tenant_object_key(key, "org_other")

    with pytest.raises(R2ValidationError):
        assert_tenant_object_key("workspaces/org_acme/../org_other/secret.csv", "org_acme")


@pytest.mark.asyncio
async def test_r2_client_http_operations_put_get_head_list_delete() -> None:
    store: dict[str, tuple[bytes, str]] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        assert "Authorization" in request.headers
        assert request.headers["Authorization"].startswith("AWS4-HMAC-SHA256 ")
        assert "x-amz-date" in request.headers

        path = request.url.path
        if request.method == "GET" and request.url.params.get("list-type") == "2":
            prefix = request.url.params.get("prefix", "")
            items_xml = "".join(
                f"<Contents><Key>{k}</Key><ETag>\"etag-{i}\"</ETag>"
                f"<Size>{len(val[0])}</Size><LastModified>2026-12-11T10:00:00Z</LastModified></Contents>"
                for i, (k, val) in enumerate(store.items())
                if k.startswith(prefix)
            )
            xml_body = (
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
                f"{items_xml}</ListBucketResult>"
            )
            return httpx.Response(200, content=xml_body.encode("utf-8"))

        # Strip /{bucket}/ prefix
        key = path.split("/", 2)[2]
        if request.method == "PUT":
            store[key] = (request.content, request.headers.get("content-type", "text/plain"))
            return httpx.Response(200, headers={"ETag": '"deadbeef"'})
        if request.method == "HEAD":
            if key not in store:
                return httpx.Response(404)
            data, ctype = store[key]
            return httpx.Response(
                200,
                headers={
                    "Content-Length": str(len(data)),
                    "Content-Type": ctype,
                    "ETag": '"deadbeef"',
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
        account_id="acct123",
        access_key_id="AKIA_TEST",
        secret_access_key="SECRET_TEST",
        bucket_name="canvasflow-context",
        http_client=http_client,
    )

    try:
        key = "workspaces/org_1/default/123456789012-data.csv"
        put_meta = await r2.put_object(key=key, data=b"a,b\n1,2\n", content_type="text/csv")
        assert put_meta.etag == "deadbeef"
        assert put_meta.size_bytes == 8

        head_meta = await r2.head_object(key)
        assert head_meta is not None
        assert head_meta.content_type == "text/csv"

        downloaded = await r2.get_object(key)
        assert downloaded == b"a,b\n1,2\n"

        listed = await r2.list_objects(prefix="workspaces/org_1/")
        assert len(listed) == 1
        assert listed[0].key == key

        await r2.delete_object(key)
        assert await r2.head_object(key) is None

        with pytest.raises(R2NotFoundError):
            await r2.get_object(key)
    finally:
        await http_client.aclose()
