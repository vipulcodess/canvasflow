"""Pure ASGI middleware for Clerk JWT verification."""

from __future__ import annotations

from collections.abc import Sequence

from fastapi.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.auth.clerk import ClerkAuthError, ClerkJWTVerifier, extract_bearer_token


def _get_header(scope: Scope, name: bytes) -> str | None:
    target = name.lower()
    for header_name, header_value in scope.get("headers", []):
        if (
            isinstance(header_name, bytes)
            and header_name.lower() == target
            and isinstance(header_value, bytes)
        ):
            return header_value.decode("latin-1")
    return None


class ClerkAuthMiddleware:
    """ASGI middleware enforcing Clerk JWT authentication on non-public HTTP routes."""

    def __init__(
        self,
        app: ASGIApp,
        *,
        verifier: ClerkJWTVerifier,
        public_paths: Sequence[str] = ("/health",),
    ) -> None:
        self.app = app
        self._verifier = verifier
        self._public_paths = frozenset(public_paths)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        method = scope.get("method", "GET").upper()
        path = scope.get("path", "")
        if method == "OPTIONS" or path in self._public_paths:
            await self.app(scope, receive, send)
            return

        try:
            token = extract_bearer_token(_get_header(scope, b"authorization"))
            auth_context = self._verifier.verify_token(token)
        except ClerkAuthError as exc:
            headers = {"WWW-Authenticate": "Bearer"} if exc.status_code == 401 else None
            response = JSONResponse(
                status_code=exc.status_code,
                content={"detail": exc.detail},
                headers=headers,
            )
            await response(scope, receive, send)
            return

        state = scope.setdefault("state", {})
        state["auth"] = auth_context
        await self.app(scope, receive, send)
