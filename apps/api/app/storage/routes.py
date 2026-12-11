"""FastAPI endpoints for Cloudflare R2 workspace file uploads and presigned URLs."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Literal, NoReturn

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    UploadFile,
    status,
)
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from app.auth import ClerkAuthContext, get_current_auth
from app.storage.r2 import (
    ALLOWED_CONTEXT_EXTENSIONS,
    R2Client,
    R2Error,
    assert_tenant_object_key,
    build_workspace_object_key,
    build_workspace_prefix,
    validate_context_file,
)

router = APIRouter(prefix="/api/files", tags=["files"])


class StorageBaseModel(BaseModel):
    """Base model configured for camelCase JSON serialization."""

    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        serialize_by_alias=True,
        extra="forbid",
    )


class PresignUploadRequest(StorageBaseModel):
    """Request payload for POST /api/files/presign."""

    filename: str = Field(min_length=1, max_length=255)
    content_type: str | None = Field(default=None, max_length=128)
    size_bytes: int | None = Field(default=None, ge=1)
    workspace_id: str | None = Field(default=None, max_length=64)
    expires_in: int | None = Field(default=None, ge=60, le=3600)


class PresignUploadResponse(StorageBaseModel):
    """Presigned R2 PUT URL response for direct client upload."""

    file_id: str
    key: str
    filename: str
    extension: str
    content_type: str
    workspace_id: str
    upload_url: str
    method: Literal["PUT"] = "PUT"
    headers: dict[str, str] = Field(default_factory=dict)
    expires_in: int
    expires_at: datetime


class UploadedFileResponse(StorageBaseModel):
    """Response payload returned after uploading a context file to R2."""

    file_id: str
    key: str
    filename: str
    extension: str
    content_type: str
    size_bytes: int
    workspace_id: str
    etag: str | None = None
    download_url: str
    expires_in: int
    uploaded_at: datetime
    preview: str | None = None


class WorkspaceFileItem(StorageBaseModel):
    """Summary metadata for a stored workspace context file in R2."""

    key: str
    filename: str
    extension: str
    workspace_id: str
    size_bytes: int
    etag: str | None = None
    last_modified: datetime | None = None


class FileListResponse(StorageBaseModel):
    """Response payload for GET /api/files."""

    tenant_id: str
    workspace_id: str | None = None
    files: list[WorkspaceFileItem]


class PresignDownloadRequest(StorageBaseModel):
    """Request payload for POST /api/files/presign-download."""

    key: str = Field(min_length=1, max_length=512)
    expires_in: int | None = Field(default=None, ge=60, le=3600)


class PresignDownloadResponse(StorageBaseModel):
    """Presigned R2 GET URL response."""

    key: str
    download_url: str
    expires_in: int
    expires_at: datetime
    size_bytes: int | None = None
    content_type: str | None = None


class DeleteFileResponse(StorageBaseModel):
    """Confirmation payload for DELETE /api/files."""

    key: str
    deleted: bool = True


def _resolve_tenant_id(auth: ClerkAuthContext) -> str:
    return auth.org_id or auth.user_id


def get_r2_client(request: Request) -> R2Client:
    """Resolve the application-scoped R2Client from app.state."""
    client = getattr(request.app.state, "r2_client", None)
    if not isinstance(client, R2Client):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Cloudflare R2 client is not initialized",
        )
    if not client.is_configured:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Cloudflare R2 storage is not configured",
        )
    return client


def _raise_http_from_r2(exc: R2Error) -> NoReturn:
    raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc


def _extract_file_item(
    key: str,
    size_bytes: int,
    etag: str | None,
    last_modified: datetime | None,
) -> WorkspaceFileItem:
    parts = key.split("/")
    workspace_id = parts[2] if len(parts) >= 4 else "default"
    raw_leaf = parts[-1] if parts else key
    # Strip `<12-hex-id>-` prefix when present
    if "-" in raw_leaf:
        prefix, rest = raw_leaf.split("-", 1)
        filename = rest if len(prefix) == 12 else raw_leaf
    else:
        filename = raw_leaf
    suffix = Path(filename).suffix.lower()
    extension = suffix if suffix in ALLOWED_CONTEXT_EXTENSIONS else ".txt"
    return WorkspaceFileItem(
        key=key,
        filename=filename,
        extension=extension,
        workspace_id=workspace_id,
        size_bytes=size_bytes,
        etag=etag,
        last_modified=last_modified,
    )


@router.post("/presign", response_model=PresignUploadResponse)
async def presign_upload(
    payload: PresignUploadRequest,
    auth: ClerkAuthContext = Depends(get_current_auth),  # noqa: B008
    r2_client: R2Client = Depends(get_r2_client),  # noqa: B008
) -> PresignUploadResponse:
    """Generate a presigned R2 PUT URL for attaching CSV/JSON/Markdown workspace context."""
    tenant_id = _resolve_tenant_id(auth)
    try:
        validated = validate_context_file(
            filename=payload.filename,
            content_type=payload.content_type,
            size_bytes=payload.size_bytes,
            max_bytes=r2_client.max_upload_bytes,
        )
        key, file_id, workspace_id = build_workspace_object_key(
            tenant_id=tenant_id,
            workspace_id=payload.workspace_id,
            filename=validated.safe_filename,
        )
        presigned = r2_client.create_presigned_url(
            method="PUT",
            key=key,
            expires_in=payload.expires_in,
            content_type=validated.content_type,
        )
    except R2Error as exc:
        _raise_http_from_r2(exc)

    return PresignUploadResponse(
        file_id=file_id,
        key=presigned.key,
        filename=validated.safe_filename,
        extension=validated.extension,
        content_type=validated.content_type,
        workspace_id=workspace_id,
        upload_url=presigned.url,
        headers=presigned.headers,
        expires_in=presigned.expires_in,
        expires_at=presigned.expires_at,
    )


@router.post(
    "/upload",
    response_model=UploadedFileResponse,
    status_code=status.HTTP_201_CREATED,
)
async def upload_file(
    file: UploadFile = File(...),  # noqa: B008
    workspace_id: str | None = Form(default=None, alias="workspaceId"),
    auth: ClerkAuthContext = Depends(get_current_auth),  # noqa: B008
    r2_client: R2Client = Depends(get_r2_client),  # noqa: B008
) -> UploadedFileResponse:
    """Validate and upload a CSV/JSON/Markdown context file to Cloudflare R2."""
    tenant_id = _resolve_tenant_id(auth)
    filename = file.filename or ""
    raw_bytes = await file.read(r2_client.max_upload_bytes + 1)

    try:
        validated = validate_context_file(
            filename=filename,
            content_type=file.content_type,
            content=raw_bytes,
            max_bytes=r2_client.max_upload_bytes,
        )
        key, file_id, resolved_workspace_id = build_workspace_object_key(
            tenant_id=tenant_id,
            workspace_id=workspace_id,
            filename=validated.safe_filename,
        )
        stored = await r2_client.put_object(
            key=key,
            data=raw_bytes,
            content_type=validated.content_type,
        )
        download_presigned = r2_client.create_presigned_url(
            method="GET",
            key=stored.key,
        )
    except R2Error as exc:
        _raise_http_from_r2(exc)

    return UploadedFileResponse(
        file_id=file_id,
        key=stored.key,
        filename=validated.safe_filename,
        extension=validated.extension,
        content_type=validated.content_type,
        size_bytes=stored.size_bytes,
        workspace_id=resolved_workspace_id,
        etag=stored.etag,
        download_url=download_presigned.url,
        expires_in=download_presigned.expires_in,
        uploaded_at=stored.last_modified or datetime.now(UTC),
        preview=validated.preview,
    )


@router.get("", response_model=FileListResponse)
async def list_files(
    workspace_id: str | None = Query(default=None, alias="workspaceId"),
    max_keys: int = Query(default=50, ge=1, le=200, alias="maxKeys"),
    auth: ClerkAuthContext = Depends(get_current_auth),  # noqa: B008
    r2_client: R2Client = Depends(get_r2_client),  # noqa: B008
) -> FileListResponse:
    """List workspace context files stored in Cloudflare R2 for the active tenant."""
    tenant_id = _resolve_tenant_id(auth)
    try:
        prefix = build_workspace_prefix(tenant_id, workspace_id)
        objects = await r2_client.list_objects(prefix=prefix, max_keys=max_keys)
    except R2Error as exc:
        _raise_http_from_r2(exc)

    files = [
        _extract_file_item(item.key, item.size_bytes, item.etag, item.last_modified)
        for item in objects
    ]
    return FileListResponse(
        tenant_id=tenant_id,
        workspace_id=workspace_id.strip() if workspace_id and workspace_id.strip() else None,
        files=files,
    )


@router.post("/presign-download", response_model=PresignDownloadResponse)
async def presign_download(
    payload: PresignDownloadRequest,
    auth: ClerkAuthContext = Depends(get_current_auth),  # noqa: B008
    r2_client: R2Client = Depends(get_r2_client),  # noqa: B008
) -> PresignDownloadResponse:
    """Generate a presigned GET URL for an existing workspace context file in R2."""
    tenant_id = _resolve_tenant_id(auth)
    try:
        scoped_key = assert_tenant_object_key(payload.key, tenant_id)
        metadata = await r2_client.head_object(scoped_key)
        if metadata is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Requested file was not found in R2",
            )
        presigned = r2_client.create_presigned_url(
            method="GET",
            key=scoped_key,
            expires_in=payload.expires_in,
        )
        return PresignDownloadResponse(
            key=presigned.key,
            download_url=presigned.url,
            expires_in=presigned.expires_in,
            expires_at=presigned.expires_at,
            size_bytes=metadata.size_bytes,
            content_type=metadata.content_type,
        )
    except R2Error as exc:
        _raise_http_from_r2(exc)


@router.delete("", response_model=DeleteFileResponse)
async def delete_file(
    key: str = Query(..., min_length=1, max_length=512),
    auth: ClerkAuthContext = Depends(get_current_auth),  # noqa: B008
    r2_client: R2Client = Depends(get_r2_client),  # noqa: B008
) -> DeleteFileResponse:
    """Delete a tenant-scoped workspace context file from Cloudflare R2."""
    tenant_id = _resolve_tenant_id(auth)
    try:
        scoped_key = assert_tenant_object_key(key, tenant_id)
        await r2_client.delete_object(scoped_key)
    except R2Error as exc:
        _raise_http_from_r2(exc)
    return DeleteFileResponse(key=scoped_key, deleted=True)
