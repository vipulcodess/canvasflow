"""FastAPI application entrypoint and route wiring."""

from __future__ import annotations

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from app.auth import ClerkAuthContext, ClerkJWTVerifier, get_current_auth
from app.config import Settings, get_settings
from app.middleware import ClerkAuthMiddleware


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
) -> FastAPI:
    """Create and configure the FastAPI application instance."""
    resolved_settings = settings or get_settings()
    resolved_verifier = verifier or ClerkJWTVerifier(
        jwks_url=resolved_settings.clerk_jwks_url,
        jwt_key=resolved_settings.clerk_jwt_key,
        issuer=resolved_settings.clerk_issuer,
        authorized_parties=resolved_settings.clerk_authorized_parties,
    )

    application = FastAPI(
        title="CanvasFlow API",
        version=resolved_settings.app_version,
    )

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
