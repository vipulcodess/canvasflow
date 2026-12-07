"""Clerk JWT token parsing and verification."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

import jwt
from jwt import InvalidTokenError, PyJWKClient, PyJWKClientError
from pydantic import BaseModel, Field


class ClerkAuthError(Exception):
    """Raised when Bearer token extraction or Clerk JWT verification fails."""

    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


class ClerkAuthContext(BaseModel):
    """Authenticated user and organization context extracted from a Clerk JWT."""

    user_id: str
    session_id: str | None = None
    org_id: str | None = None
    org_role: str | None = None
    org_slug: str | None = None
    claims: dict[str, Any] = Field(default_factory=dict)


def extract_bearer_token(authorization_header: str | None) -> str:
    """Extract a Bearer token from an Authorization header."""
    if not authorization_header:
        raise ClerkAuthError(status_code=401, detail="Missing Authorization header")

    parts = authorization_header.strip().split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
        raise ClerkAuthError(status_code=401, detail="Invalid Authorization header format")

    return parts[1].strip()


def _as_optional_str(value: object) -> str | None:
    if isinstance(value, str) and value.strip():
        return value
    return None


class ClerkJWTVerifier:
    """Verifies Clerk RS256 session JWTs via PEM public key or JWKS endpoint."""

    def __init__(
        self,
        *,
        jwks_url: str | None = None,
        jwt_key: str | None = None,
        issuer: str | None = None,
        authorized_parties: Sequence[str] = (),
        jwk_client: PyJWKClient | None = None,
    ) -> None:
        self._jwt_key = jwt_key.replace("\\n", "\n").strip() if jwt_key else None
        self._issuer = issuer.strip() if issuer else None
        self._authorized_parties = tuple(p for p in authorized_parties if p)
        if jwk_client is not None:
            self._jwk_client: PyJWKClient | None = jwk_client
        elif jwks_url and jwks_url.strip():
            self._jwk_client = PyJWKClient(jwks_url.strip(), cache_keys=True)
        else:
            self._jwk_client = None

    @property
    def is_configured(self) -> bool:
        """Return True when a public key or JWKS client is available."""
        return self._jwt_key is not None or self._jwk_client is not None

    def _resolve_signing_key(self, token: str) -> Any:
        if self._jwt_key is not None:
            return self._jwt_key
        assert self._jwk_client is not None
        try:
            return self._jwk_client.get_signing_key_from_jwt(token).key
        except PyJWKClientError as exc:
            raise ClerkAuthError(
                status_code=401,
                detail="Unable to resolve Clerk signing key",
            ) from exc

    def verify_token(self, token: str) -> ClerkAuthContext:
        """Validate a Clerk JWT and extract user and organization claims."""
        if not self.is_configured:
            raise ClerkAuthError(
                status_code=503,
                detail="Clerk JWT verification is not configured",
            )

        signing_key = self._resolve_signing_key(token)

        try:
            claims: dict[str, Any] = jwt.decode(
                token,
                signing_key,
                algorithms=["RS256"],
                issuer=self._issuer,
                leeway=5,
                options={
                    "require": ["exp", "sub"],
                    "verify_exp": True,
                    "verify_nbf": True,
                    "verify_iss": self._issuer is not None,
                    "verify_aud": False,
                },
            )
        except InvalidTokenError as exc:
            raise ClerkAuthError(
                status_code=401,
                detail="Invalid or expired Clerk token",
            ) from exc

        if self._authorized_parties:
            azp = claims.get("azp")
            if not isinstance(azp, str) or azp not in self._authorized_parties:
                raise ClerkAuthError(status_code=401, detail="Invalid authorized party")

        user_id = _as_optional_str(claims.get("sub"))
        if user_id is None:
            raise ClerkAuthError(status_code=401, detail="Token subject claim is missing")

        # Support both Clerk v1 top-level org claims and v2 nested `o` claims.
        org_claim = claims.get("o")
        org_dict = org_claim if isinstance(org_claim, dict) else {}

        org_id = _as_optional_str(claims.get("org_id")) or _as_optional_str(org_dict.get("id"))
        org_role = _as_optional_str(claims.get("org_role")) or _as_optional_str(
            org_dict.get("rol")
        )
        org_slug = _as_optional_str(claims.get("org_slug")) or _as_optional_str(
            org_dict.get("slg")
        )

        return ClerkAuthContext(
            user_id=user_id,
            session_id=_as_optional_str(claims.get("sid")),
            org_id=org_id,
            org_role=org_role,
            org_slug=org_slug,
            claims=claims,
        )
