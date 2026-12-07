"""FastAPI dependencies for accessing authenticated Clerk context."""

from __future__ import annotations

from fastapi import HTTPException, Request, status

from app.auth.clerk import ClerkAuthContext


def get_current_auth(request: Request) -> ClerkAuthContext:
    """Return the verified ClerkAuthContext attached by ClerkAuthMiddleware."""
    auth = getattr(request.state, "auth", None)
    if not isinstance(auth, ClerkAuthContext):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return auth
