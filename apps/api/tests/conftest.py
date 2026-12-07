"""Shared pytest fixtures for CanvasFlow API tests."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


@dataclass(frozen=True)
class RSAKeyPair:
    private_pem: str
    public_pem: str


def _generate_rsa_keypair() -> RSAKeyPair:
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private_pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode("utf-8")
    public_pem = (
        private_key.public_key()
        .public_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PublicFormat.SubjectPublicKeyInfo,
        )
        .decode("utf-8")
    )
    return RSAKeyPair(private_pem=private_pem, public_pem=public_pem)


@pytest.fixture(scope="session")
def rsa_keypair() -> RSAKeyPair:
    """Primary RSA keypair used to sign test Clerk JWTs."""
    return _generate_rsa_keypair()


@pytest.fixture(scope="session")
def other_rsa_keypair() -> RSAKeyPair:
    """Secondary RSA keypair used to test signature mismatch rejections."""
    return _generate_rsa_keypair()


@pytest.fixture()
def token_factory(rsa_keypair: RSAKeyPair) -> Callable[..., str]:
    """Build signed RS256 JWT tokens with configurable Clerk claims."""

    def _make_token(
        *,
        sub: str | None = "user_2abc123",
        sid: str | None = "sess_2xyz789",
        org_id: str | None = "org_2team456",
        org_role: str | None = "org:admin",
        org_slug: str | None = "acme-ai",
        nested_org: dict[str, str] | None = None,
        issuer: str | None = "https://clerk.canvasflow.test",
        azp: str | None = "http://localhost:3000",
        expires_delta: timedelta = timedelta(minutes=15),
        private_pem: str | None = None,
        headers: dict[str, Any] | None = None,
    ) -> str:
        now = datetime.now(tz=UTC)
        payload: dict[str, Any] = {
            "iat": int(now.timestamp()),
            "nbf": int((now - timedelta(seconds=5)).timestamp()),
            "exp": int((now + expires_delta).timestamp()),
        }
        if sub is not None:
            payload["sub"] = sub
        if sid is not None:
            payload["sid"] = sid
        if org_id is not None:
            payload["org_id"] = org_id
        if org_role is not None:
            payload["org_role"] = org_role
        if org_slug is not None:
            payload["org_slug"] = org_slug
        if nested_org is not None:
            payload["o"] = nested_org
        if issuer is not None:
            payload["iss"] = issuer
        if azp is not None:
            payload["azp"] = azp

        return jwt.encode(
            payload,
            private_pem or rsa_keypair.private_pem,
            algorithm="RS256",
            headers=headers,
        )

    return _make_token


@pytest.fixture()
def api_settings(rsa_keypair: RSAKeyPair) -> Settings:
    """Settings configured with test RSA public key and CORS origins."""
    return Settings(
        cors_origins=["http://localhost:3000", "https://app.canvasflow.test"],
        clerk_jwt_key=rsa_keypair.public_pem,
        clerk_issuer="https://clerk.canvasflow.test",
        clerk_authorized_parties=["http://localhost:3000"],
    )


@pytest.fixture()
def client(api_settings: Settings) -> TestClient:
    """FastAPI TestClient with Clerk JWT verification enabled."""
    app = create_app(settings=api_settings)
    return TestClient(app)


@pytest.fixture()
def unconfigured_client() -> TestClient:
    """FastAPI TestClient without Clerk JWT verification keys configured."""
    app = create_app(
        settings=Settings(
            cors_origins=["http://localhost:3000"],
            clerk_jwks_url=None,
            clerk_jwt_key=None,
        )
    )
    return TestClient(app)
