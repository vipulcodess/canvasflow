"""FastAPI application entrypoint and route wiring."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from app.ai import OpenRouterClient
from app.auth import ClerkAuthContext, ClerkJWTVerifier, get_current_auth
from app.chat import router as chat_router
from app.config import Settings, get_settings
from app.db import BaseSQLSessionStore, create_session_store
from app.middleware import ClerkAuthMiddleware
from app.sessions import router as sessions_router
from app.storage import R2Client
from app.storage import router as storage_router


class HealthResponse(BaseModel):
    """Health check response payload."""

    status: str
    service: str
    version: str


class AuthMeResponse(BaseModel):
    """Authenticated Clerk user and organization summary."""

    user_id: str
    session_id: str | None = None
    org_id: str | None = None
    org_role: str | None = None
    org_slug: str | None = None


def create_app(
    settings: Settings | None = None,
    *,
    verifier: ClerkJWTVerifier | None = None,
    openrouter_client: OpenRouterClient | None = None,
    r2_client: R2Client | None = None,
    session_store: BaseSQLSessionStore | None = None,
) -> FastAPI:
    """Create and configure the FastAPI application instance."""
    resolved_settings = settings or get_settings()
    resolved_verifier = verifier or ClerkJWTVerifier(
        jwks_url=resolved_settings.clerk_jwks_url,
        jwt_key=resolved_settings.clerk_jwt_key,
        issuer=resolved_settings.clerk_issuer,
        authorized_parties=resolved_settings.clerk_authorized_parties,
    )
    owns_openrouter_client = openrouter_client is None
    resolved_openrouter_client = openrouter_client or OpenRouterClient(
        api_key=resolved_settings.openrouter_api_key,
        base_url=resolved_settings.openrouter_base_url,
        app_url=resolved_settings.openrouter_app_url,
        app_title=resolved_settings.openrouter_app_title,
        timeout_seconds=resolved_settings.openrouter_timeout_seconds,
        max_retries=resolved_settings.openrouter_max_retries,
    )
    owns_r2_client = r2_client is None
    resolved_r2_client = r2_client or R2Client.from_settings(resolved_settings)
    owns_session_store = session_store is None
    resolved_session_store = session_store or create_session_store(resolved_settings)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        await resolved_session_store.initialize()
        try:
            yield
        finally:
            if owns_openrouter_client:
                await resolved_openrouter_client.aclose()
            if owns_r2_client:
                await resolved_r2_client.aclose()
            if owns_session_store:
                await resolved_session_store.aclose()

    application = FastAPI(
        title="CanvasFlow API",
        version=resolved_settings.app_version,
        lifespan=lifespan,
    )
    application.state.settings = resolved_settings
    application.state.openrouter_client = resolved_openrouter_client
    application.state.r2_client = resolved_r2_client
    application.state.session_store = resolved_session_store

    @application.get("/health", response_model=HealthResponse, tags=["system"])
    async def health() -> HealthResponse:
        return HealthResponse(
            status="ok",
            service=resolved_settings.app_name,
            version=resolved_settings.app_version,
        )

    @application.get("/api/auth/me", response_model=AuthMeResponse, tags=["auth"])
    async def auth_me(
        auth: ClerkAuthContext = Depends(get_current_auth),  # noqa: B008
    ) -> AuthMeResponse:
        return AuthMeResponse(
            user_id=auth.user_id,
            session_id=auth.session_id,
            org_id=auth.org_id,
            org_role=auth.org_role,
            org_slug=auth.org_slug,
        )

    application.include_router(chat_router)
    application.include_router(sessions_router)
    application.include_router(storage_router)

    # Register ClerkAuthMiddleware before CORSMiddleware so CORS is outermost and
    # still attaches headers to OPTIONS preflight and 401/503 auth error responses.
    application.add_middleware(
        ClerkAuthMiddleware,
        verifier=resolved_verifier,
        public_paths=resolved_settings.public_paths,
    )
    application.add_middleware(
        CORSMiddleware,
        allow_origins=resolved_settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    return application


app = create_app()
