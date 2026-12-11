"""Cloudflare R2 S3-compatible async client, AWS SigV4 presigner, and file validation."""

from __future__ import annotations

import hashlib
import hmac
import json
import posixpath
import re
import uuid
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Literal
from urllib.parse import quote, urlparse

import httpx
from pydantic import BaseModel, Field

if TYPE_CHECKING:
    from app.config import Settings

PresignMethod = Literal["GET", "PUT"]

ALLOWED_CONTEXT_EXTENSIONS: dict[str, str] = {
    ".csv": "text/csv",
    ".json": "application/json",
    ".md": "text/markdown",
    ".markdown": "text/markdown",
}

COMPATIBLE_MIME_TYPES: dict[str, frozenset[str]] = {
    ".csv": frozenset(
        {
            "text/csv",
            "application/csv",
            "application/vnd.ms-excel",
            "text/plain",
            "application/octet-stream",
        }
    ),
    ".json": frozenset(
        {
            "application/json",
            "text/json",
            "text/plain",
            "application/octet-stream",
        }
    ),
    ".md": frozenset(
        {
            "text/markdown",
            "text/x-markdown",
            "text/plain",
            "application/octet-stream",
        }
    ),
    ".markdown": frozenset(
        {
            "text/markdown",
            "text/x-markdown",
            "text/plain",
            "application/octet-stream",
        }
    ),
}

_SAFE_SEGMENT_RE = re.compile(r"[^A-Za-z0-9._-]+")
_WORKSPACE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_TENANT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")


class R2Error(Exception):
    """Base exception raised for Cloudflare R2 storage errors."""

    def __init__(
        self,
        detail: str,
        *,
        status_code: int = 502,
        code: str = "R2_ERROR",
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code
        self.code = code


class R2ConfigError(R2Error):
    """Raised when Cloudflare R2 credentials or bucket settings are missing."""

    def __init__(self, detail: str = "Cloudflare R2 storage is not configured") -> None:
        super().__init__(detail, status_code=503, code="R2_NOT_CONFIGURED")


class R2ValidationError(R2Error):
    """Raised when an uploaded context file or object key fails validation."""

    def __init__(self, detail: str, *, status_code: int = 400) -> None:
        super().__init__(detail, status_code=status_code, code="R2_VALIDATION_ERROR")


class R2PermissionError(R2Error):
    """Raised when accessing an R2 object key outside the authenticated tenant scope."""

    def __init__(self, detail: str = "Access denied for requested workspace object") -> None:
        super().__init__(detail, status_code=403, code="R2_FORBIDDEN")


class R2NotFoundError(R2Error):
    """Raised when a requested R2 object does not exist."""

    def __init__(self, detail: str = "Requested file was not found in R2") -> None:
        super().__init__(detail, status_code=404, code="R2_NOT_FOUND")


class R2UpstreamError(R2Error):
    """Raised when Cloudflare R2 responds with an unexpected HTTP error or transport failure."""

    def __init__(self, detail: str, *, status_code: int = 502) -> None:
        super().__init__(detail, status_code=status_code, code="R2_UPSTREAM_ERROR")


class PresignedUrlResult(BaseModel):
    """Presigned R2 URL metadata returned by `R2Client.create_presigned_url`."""

    url: str
    method: PresignMethod
    key: str
    expires_in: int = Field(ge=1)
    expires_at: datetime
    headers: dict[str, str] = Field(default_factory=dict)


class R2ObjectMetadata(BaseModel):
    """Metadata for a stored object in Cloudflare R2."""

    key: str
    size_bytes: int = Field(ge=0)
    content_type: str | None = None
    etag: str | None = None
    last_modified: datetime | None = None


@dataclass(frozen=True)
class ValidatedContextFile:
    """Validated CSV, JSON, or Markdown context file metadata and optional text body."""

    safe_filename: str
    extension: str
    content_type: str
    size_bytes: int | None
    text_content: str | None = None
    preview: str | None = None


def sanitize_workspace_id(workspace_id: str | None) -> str:
    """Normalize and validate an optional workspace identifier."""
    if workspace_id is None:
        return "default"
    cleaned = workspace_id.strip()
    if not cleaned:
        return "default"
    if not _WORKSPACE_ID_RE.fullmatch(cleaned):
        raise R2ValidationError(
            "workspace_id must contain 1-64 alphanumeric, underscore, or hyphen characters"
        )
    return cleaned


def sanitize_tenant_id(tenant_id: str) -> str:
    """Validate and normalize a Clerk org_id or user_id used as R2 tenant prefix."""
    cleaned = tenant_id.strip()
    if not cleaned or not _TENANT_ID_RE.fullmatch(cleaned):
        raise R2ValidationError("Invalid tenant identifier for workspace storage")
    return cleaned


def sanitize_filename(filename: str) -> tuple[str, str]:
    """Sanitize a client filename and verify it uses a supported context extension."""
    raw_name = Path(filename.strip().replace("\\", "/")).name
    if not raw_name or raw_name in {".", ".."}:
        raise R2ValidationError("Filename must not be empty")

    suffix = Path(raw_name).suffix.lower()
    if suffix not in ALLOWED_CONTEXT_EXTENSIONS:
        supported = ", ".join(sorted(ALLOWED_CONTEXT_EXTENSIONS))
        raise R2ValidationError(
            f"Unsupported file type '{suffix or 'none'}'. Allowed extensions: {supported}",
            status_code=415,
        )

    stem = Path(raw_name).stem
    safe_stem = _SAFE_SEGMENT_RE.sub("-", stem).strip(".-_") or "context"
    safe_stem = safe_stem[:80]
    safe_name = f"{safe_stem}{suffix}"
    return safe_name, suffix


def normalize_content_type(raw_content_type: str | None, extension: str) -> str:
    """Validate an optional Content-Type header and resolve a canonical MIME type."""
    canonical = ALLOWED_CONTEXT_EXTENSIONS[extension]
    if raw_content_type is None or not raw_content_type.strip():
        return canonical

    media_type = raw_content_type.split(";", 1)[0].strip().lower()
    if media_type not in COMPATIBLE_MIME_TYPES[extension]:
        raise R2ValidationError(
            f"Content-Type '{media_type}' is not valid for {extension} context files",
            status_code=415,
        )
    if media_type in {"text/plain", "application/octet-stream"}:
        return canonical
    return media_type


def validate_context_file(
    *,
    filename: str,
    content_type: str | None = None,
    content: bytes | None = None,
    size_bytes: int | None = None,
    max_bytes: int = 5 * 1024 * 1024,
) -> ValidatedContextFile:
    """Validate a CSV, JSON, or Markdown context file for upload or presigning."""
    safe_filename, extension = sanitize_filename(filename)
    resolved_mime = normalize_content_type(content_type, extension)

    if content is None:
        if size_bytes is not None:
            if size_bytes <= 0:
                raise R2ValidationError("File size must be greater than 0 bytes")
            if size_bytes > max_bytes:
                raise R2ValidationError(
                    f"File exceeds maximum allowed size of {max_bytes} bytes",
                    status_code=413,
                )
        return ValidatedContextFile(
            safe_filename=safe_filename,
            extension=extension,
            content_type=resolved_mime,
            size_bytes=size_bytes,
        )

    actual_size = len(content)
    if actual_size == 0:
        raise R2ValidationError("Uploaded file is empty")
    if actual_size > max_bytes:
        raise R2ValidationError(
            f"Uploaded file ({actual_size} bytes) exceeds maximum size of {max_bytes} bytes",
            status_code=413,
        )

    try:
        text = content.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise R2ValidationError("Context file must be valid UTF-8 text") from exc

    if extension == ".json":
        try:
            json.loads(text)
        except ValueError as exc:
            raise R2ValidationError(f"Invalid JSON context file: {exc}") from exc

    preview = text[:400].strip()
    return ValidatedContextFile(
        safe_filename=safe_filename,
        extension=extension,
        content_type=resolved_mime,
        size_bytes=actual_size,
        text_content=text,
        preview=preview,
    )


def build_workspace_prefix(tenant_id: str, workspace_id: str | None = None) -> str:
    """Build the tenant-scoped R2 key prefix for workspace context files."""
    safe_tenant = sanitize_tenant_id(tenant_id)
    if workspace_id is None or not workspace_id.strip():
        return f"workspaces/{safe_tenant}/"
    safe_workspace = sanitize_workspace_id(workspace_id)
    return f"workspaces/{safe_tenant}/{safe_workspace}/"


def build_workspace_object_key(
    *,
    tenant_id: str,
    workspace_id: str | None,
    filename: str,
    file_id: str | None = None,
) -> tuple[str, str, str]:
    """Return `(object_key, file_id, safe_workspace_id)` scoped to a tenant workspace."""
    safe_tenant = sanitize_tenant_id(tenant_id)
    safe_workspace = sanitize_workspace_id(workspace_id)
    safe_filename, _ = sanitize_filename(filename)
    resolved_file_id = file_id or uuid.uuid4().hex[:12]
    key = f"workspaces/{safe_tenant}/{safe_workspace}/{resolved_file_id}-{safe_filename}"
    return key, resolved_file_id, safe_workspace


def assert_tenant_object_key(key: str, tenant_id: str) -> str:
    """Ensure an object key is well-formed and belongs to the authenticated tenant."""
    cleaned = key.strip().lstrip("/")
    if not cleaned or ".." in cleaned.split("/"):
        raise R2ValidationError("Invalid object key")
    expected_prefix = f"workspaces/{sanitize_tenant_id(tenant_id)}/"
    if not cleaned.startswith(expected_prefix):
        raise R2PermissionError("Requested object does not belong to the active tenant")
    return cleaned


def _rfc3986_quote(value: str, *, safe: str = "-_.~") -> str:
    return quote(value, safe=safe)


def _sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _hmac_sha256(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _derive_signing_key(
    secret_key: str,
    date_stamp: str,
    region: str,
    service: str = "s3",
) -> bytes:
    k_date = _hmac_sha256(f"AWS4{secret_key}".encode(), date_stamp)
    k_region = _hmac_sha256(k_date, region)
    k_service = _hmac_sha256(k_region, service)
    return _hmac_sha256(k_service, "aws4_request")


def _parse_list_objects_xml(xml_bytes: bytes) -> list[R2ObjectMetadata]:
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError as exc:
        raise R2UpstreamError(f"Malformed R2 list response XML: {exc}") from exc

    items: list[R2ObjectMetadata] = []
    for elem in root.iter():
        tag = elem.tag.split("}", 1)[-1]
        if tag != "Contents":
            continue
        values: dict[str, str] = {}
        for child in elem:
            child_tag = child.tag.split("}", 1)[-1]
            if child.text is not None:
                values[child_tag] = child.text.strip()

        key = values.get("Key")
        if not key:
            continue

        size_raw = values.get("Size", "0")
        try:
            size_bytes = max(0, int(size_raw))
        except ValueError:
            size_bytes = 0

        etag = values.get("ETag")
        if etag:
            etag = etag.strip('"')

        last_modified: datetime | None = None
        lm_raw = values.get("LastModified")
        if lm_raw:
            try:
                last_modified = datetime.fromisoformat(lm_raw.replace("Z", "+00:00"))
            except ValueError:
                last_modified = None

        items.append(
            R2ObjectMetadata(
                key=key,
                size_bytes=size_bytes,
                etag=etag,
                last_modified=last_modified,
            )
        )
    return items


class R2Client:
    """Async Cloudflare R2 client supporting AWS SigV4 presigned URLs and S3 operations."""

    def __init__(
        self,
        *,
        account_id: str | None = None,
        access_key_id: str | None = None,
        secret_access_key: str | None = None,
        bucket_name: str | None = None,
        endpoint_url: str | None = None,
        region: str = "auto",
        presign_ttl_seconds: int = 900,
        max_upload_bytes: int = 5 * 1024 * 1024,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._account_id = account_id.strip() if account_id and account_id.strip() else None
        self._access_key_id = (
            access_key_id.strip() if access_key_id and access_key_id.strip() else None
        )
        self._secret_access_key = (
            secret_access_key.strip() if secret_access_key and secret_access_key.strip() else None
        )
        self._bucket_name = bucket_name.strip() if bucket_name and bucket_name.strip() else None
        resolved_endpoint = (
            endpoint_url.strip().rstrip("/")
            if endpoint_url and endpoint_url.strip()
            else (
                f"https://{self._account_id}.r2.cloudflarestorage.com"
                if self._account_id
                else None
            )
        )
        self._endpoint_url = resolved_endpoint
        self._region = region.strip() or "auto"
        self._presign_ttl_seconds = max(60, min(presign_ttl_seconds, 3600))
        self._max_upload_bytes = max(1024, max_upload_bytes)
        self._owns_client = http_client is None
        self._client = http_client

    @classmethod
    def from_settings(cls, settings: Settings) -> R2Client:
        """Construct an R2Client from application Settings."""
        return cls(
            account_id=settings.r2_account_id,
            access_key_id=settings.r2_access_key_id,
            secret_access_key=settings.r2_secret_access_key,
            bucket_name=settings.r2_bucket_name,
            endpoint_url=settings.r2_endpoint_url,
            region=settings.r2_region,
            presign_ttl_seconds=settings.r2_presign_ttl_seconds,
            max_upload_bytes=settings.r2_max_upload_bytes,
        )

    @property
    def is_configured(self) -> bool:
        """Return True when R2 endpoint, bucket, and S3 API credentials are configured."""
        return bool(
            self._endpoint_url
            and self._bucket_name
            and self._access_key_id
            and self._secret_access_key
        )

    @property
    def max_upload_bytes(self) -> int:
        """Return the maximum permitted upload size in bytes."""
        return self._max_upload_bytes

    @property
    def default_presign_ttl_seconds(self) -> int:
        """Return the default presigned URL TTL in seconds."""
        return self._presign_ttl_seconds

    def _require_config(self) -> tuple[str, str, str, str]:
        if not self.is_configured:
            raise R2ConfigError()
        assert self._endpoint_url is not None
        assert self._bucket_name is not None
        assert self._access_key_id is not None
        assert self._secret_access_key is not None
        return (
            self._endpoint_url,
            self._bucket_name,
            self._access_key_id,
            self._secret_access_key,
        )

    def _get_http_client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(timeout=httpx.Timeout(30.0))
        return self._client

    async def aclose(self) -> None:
        """Close the underlying HTTP client when owned by this instance."""
        if self._owns_client and self._client is not None:
            await self._client.aclose()
            self._client = None

    def _object_path(self, key: str | None = None) -> tuple[str, str, str]:
        endpoint, bucket, _, _ = self._require_config()
        parsed = urlparse(endpoint)
        base_path = parsed.path.rstrip("/")
        bucket_segment = _rfc3986_quote(bucket, safe="-_.~")
        if key is None:
            canonical_uri = posixpath.normpath(f"{base_path}/{bucket_segment}")
            if not canonical_uri.startswith("/"):
                canonical_uri = f"/{canonical_uri}"
        else:
            clean_key = key.lstrip("/")
            encoded_key = _rfc3986_quote(clean_key, safe="/-_.~")
            canonical_uri = f"{base_path}/{bucket_segment}/{encoded_key}"
        return f"{parsed.scheme}://{parsed.netloc}", parsed.netloc, canonical_uri

    def create_presigned_url(
        self,
        *,
        method: PresignMethod,
        key: str,
        expires_in: int | None = None,
        content_type: str | None = None,
        now: datetime | None = None,
    ) -> PresignedUrlResult:
        """Generate an AWS SigV4 presigned GET or PUT URL for Cloudflare R2."""
        _, _, access_key, secret_key = self._require_config()
        origin, host, canonical_uri = self._object_path(key)
        ttl = expires_in if expires_in is not None else self._presign_ttl_seconds
        if ttl < 1 or ttl > 604800:
            raise R2ValidationError("expires_in must be between 1 and 604800 seconds")

        ts = (now or datetime.now(UTC)).astimezone(UTC)
        amz_date = ts.strftime("%Y%m%dT%H%M%SZ")
        date_stamp = ts.strftime("%Y%m%d")
        credential_scope = f"{date_stamp}/{self._region}/s3/aws4_request"

        query_items = [
            ("X-Amz-Algorithm", "AWS4-HMAC-SHA256"),
            ("X-Amz-Credential", f"{access_key}/{credential_scope}"),
            ("X-Amz-Date", amz_date),
            ("X-Amz-Expires", str(ttl)),
            ("X-Amz-SignedHeaders", "host"),
        ]
        query_items.sort(key=lambda pair: pair[0])
        canonical_query = "&".join(
            f"{_rfc3986_quote(k)}={_rfc3986_quote(v)}" for k, v in query_items
        )
        canonical_headers = f"host:{host}\n"
        signed_headers = "host"
        canonical_request = "\n".join(
            [
                method,
                canonical_uri,
                canonical_query,
                canonical_headers,
                signed_headers,
                "UNSIGNED-PAYLOAD",
            ]
        )

        string_to_sign = "\n".join(
            [
                "AWS4-HMAC-SHA256",
                amz_date,
                credential_scope,
                _sha256_hex(canonical_request.encode("utf-8")),
            ]
        )
        signing_key = _derive_signing_key(secret_key, date_stamp, self._region)
        signature = hmac.new(
            signing_key, string_to_sign.encode("utf-8"), hashlib.sha256
        ).hexdigest()

        signed_url = f"{origin}{canonical_uri}?{canonical_query}&X-Amz-Signature={signature}"
        headers = {"Content-Type": content_type} if (method == "PUT" and content_type) else {}

        return PresignedUrlResult(
            url=signed_url,
            method=method,
            key=key.lstrip("/"),
            expires_in=ttl,
            expires_at=ts + timedelta(seconds=ttl),
            headers=headers,
        )

    def _signed_headers(
        self,
        *,
        method: str,
        canonical_uri: str,
        host: str,
        query_params: dict[str, str] | None = None,
        payload: bytes = b"",
        extra_headers: dict[str, str] | None = None,
        now: datetime | None = None,
    ) -> tuple[dict[str, str], str]:
        _, _, access_key, secret_key = self._require_config()
        ts = (now or datetime.now(UTC)).astimezone(UTC)
        amz_date = ts.strftime("%Y%m%dT%H%M%SZ")
        date_stamp = ts.strftime("%Y%m%d")
        credential_scope = f"{date_stamp}/{self._region}/s3/aws4_request"
        payload_hash = _sha256_hex(payload)

        headers_to_sign: dict[str, str] = {
            "host": host,
            "x-amz-content-sha256": payload_hash,
            "x-amz-date": amz_date,
        }
        if extra_headers:
            for k, v in extra_headers.items():
                headers_to_sign[k.lower()] = v.strip()

        sorted_header_keys = sorted(headers_to_sign.keys())
        canonical_headers = "".join(f"{k}:{headers_to_sign[k]}\n" for k in sorted_header_keys)
        signed_headers = ";".join(sorted_header_keys)

        sorted_query = sorted((query_params or {}).items(), key=lambda pair: pair[0])
        canonical_query = "&".join(
            f"{_rfc3986_quote(k)}={_rfc3986_quote(v)}" for k, v in sorted_query
        )

        canonical_request = "\n".join(
            [
                method,
                canonical_uri,
                canonical_query,
                canonical_headers,
                signed_headers,
                payload_hash,
            ]
        )
        string_to_sign = "\n".join(
            [
                "AWS4-HMAC-SHA256",
                amz_date,
                credential_scope,
                _sha256_hex(canonical_request.encode("utf-8")),
            ]
        )
        signing_key = _derive_signing_key(secret_key, date_stamp, self._region)
        signature = hmac.new(
            signing_key, string_to_sign.encode("utf-8"), hashlib.sha256
        ).hexdigest()

        authorization = (
            f"AWS4-HMAC-SHA256 Credential={access_key}/{credential_scope}, "
            f"SignedHeaders={signed_headers}, Signature={signature}"
        )
        request_headers = {k: v for k, v in headers_to_sign.items() if k != "host"}
        request_headers["Authorization"] = authorization
        return request_headers, canonical_query

    async def _request(
        self,
        *,
        method: str,
        key: str | None = None,
        query_params: dict[str, str] | None = None,
        payload: bytes = b"",
        extra_headers: dict[str, str] | None = None,
    ) -> httpx.Response:
        origin, host, canonical_uri = self._object_path(key)
        headers, canonical_query = self._signed_headers(
            method=method,
            canonical_uri=canonical_uri,
            host=host,
            query_params=query_params,
            payload=payload,
            extra_headers=extra_headers,
        )
        url = f"{origin}{canonical_uri}"
        if canonical_query:
            url = f"{url}?{canonical_query}"

        client = self._get_http_client()
        try:
            response = await client.request(
                method,
                url,
                headers=headers,
                content=payload if payload else None,
            )
        except httpx.HTTPError as exc:
            raise R2UpstreamError(f"Cloudflare R2 request failed: {exc}") from exc

        return response

    async def put_object(
        self,
        *,
        key: str,
        data: bytes,
        content_type: str,
    ) -> R2ObjectMetadata:
        """Upload raw bytes to Cloudflare R2 under the given key."""
        response = await self._request(
            method="PUT",
            key=key,
            payload=data,
            extra_headers={"content-type": content_type},
        )
        if response.status_code >= 400:
            raise R2UpstreamError(
                f"R2 upload failed with HTTP {response.status_code}: {response.text[:200]}"
            )
        etag = response.headers.get("etag")
        return R2ObjectMetadata(
            key=key.lstrip("/"),
            size_bytes=len(data),
            content_type=content_type,
            etag=etag.strip('"') if etag else None,
            last_modified=datetime.now(UTC),
        )

    async def get_object(self, key: str) -> bytes:
        """Download object bytes from Cloudflare R2."""
        response = await self._request(method="GET", key=key)
        if response.status_code == 404:
            raise R2NotFoundError()
        if response.status_code >= 400:
            raise R2UpstreamError(
                f"R2 download failed with HTTP {response.status_code}: {response.text[:200]}"
            )
        return response.content

    async def head_object(self, key: str) -> R2ObjectMetadata | None:
        """Fetch object metadata from Cloudflare R2, returning None when absent."""
        response = await self._request(method="HEAD", key=key)
        if response.status_code == 404:
            return None
        if response.status_code >= 400:
            raise R2UpstreamError(f"R2 HEAD failed with HTTP {response.status_code}")

        size_header = response.headers.get("content-length", "0")
        try:
            size_bytes = max(0, int(size_header))
        except ValueError:
            size_bytes = 0
        etag = response.headers.get("etag")
        return R2ObjectMetadata(
            key=key.lstrip("/"),
            size_bytes=size_bytes,
            content_type=response.headers.get("content-type"),
            etag=etag.strip('"') if etag else None,
        )

    async def list_objects(self, *, prefix: str, max_keys: int = 50) -> list[R2ObjectMetadata]:
        """List R2 objects matching the given key prefix."""
        bounded = max(1, min(max_keys, 200))
        response = await self._request(
            method="GET",
            key=None,
            query_params={
                "list-type": "2",
                "max-keys": str(bounded),
                "prefix": prefix.lstrip("/"),
            },
        )
        if response.status_code >= 400:
            raise R2UpstreamError(
                f"R2 list failed with HTTP {response.status_code}: {response.text[:200]}"
            )
        return _parse_list_objects_xml(response.content)

    async def delete_object(self, key: str) -> None:
        """Delete an object from Cloudflare R2."""
        response = await self._request(method="DELETE", key=key)
        if response.status_code not in (200, 204, 404):
            raise R2UpstreamError(
                f"R2 delete failed with HTTP {response.status_code}: {response.text[:200]}"
            )
