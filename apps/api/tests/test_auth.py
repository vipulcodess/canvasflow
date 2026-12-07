"""Tests for Clerk JWT verification middleware and auth context extraction."""

from __future__ import annotations

from collections.abc import Callable
from datetime import timedelta
from types import SimpleNamespace

from fastapi.testclient import TestClient

from app.auth.clerk import ClerkJWTVerifier
from app.config import Settings
from app.main import create_app
from tests.conftest import RSAKeyPair


def test_protected_route_requires_authorization_header(client: TestClient) -> None:
    response = client.get("/api/auth/me", headers={"Origin": "http://localhost:3000"})
    assert response.status_code == 401
    assert response.json()["detail"] == "Missing Authorization header"
    assert response.headers["www-authenticate"] == "Bearer"
    # Verify CORS middleware wraps 401 auth errors cleanly.
    assert response.headers["access-control-allow-origin"] == "http://localhost:3000"


def test_protected_route_rejects_malformed_bearer_header(client: TestClient) -> None:
    for header_value in ("Basic abc123", "Bearer", "Bearer   ", "Token xyz"):
        response = client.get("/api/auth/me", headers={"Authorization": header_value})
        assert response.status_code == 401
        assert response.json()["detail"] == "Invalid Authorization header format"


def test_protected_route_accepts_valid_clerk_v1_token(
    client: TestClient,
    token_factory: Callable[..., str],
) -> None:
    token = token_factory()
    response = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200
    assert response.json() == {
        "user_id": "user_2abc123",
        "session_id": "sess_2xyz789",
        "org_id": "org_2team456",
        "org_role": "org:admin",
        "org_slug": "acme-ai",
    }


def test_protected_route_accepts_clerk_v2_nested_org_claims(
    client: TestClient,
    token_factory: Callable[..., str],
) -> None:
    token = token_factory(
        org_id=None,
        org_role=None,
        org_slug=None,
        nested_org={"id": "org_v2_999", "rol": "org:member", "slg": "canvas-labs"},
    )
    response = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200
    assert response.json() == {
        "user_id": "user_2abc123",
        "session_id": "sess_2xyz789",
        "org_id": "org_v2_999",
        "org_role": "org:member",
        "org_slug": "canvas-labs",
    }


def test_protected_route_rejects_expired_token(
    client: TestClient,
    token_factory: Callable[..., str],
) -> None:
    expired_token = token_factory(expires_delta=timedelta(minutes=-5))
    response = client.get("/api/auth/me", headers={"Authorization": f"Bearer {expired_token}"})
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid or expired Clerk token"


def test_protected_route_rejects_wrong_signature(
    client: TestClient,
    token_factory: Callable[..., str],
    other_rsa_keypair: RSAKeyPair,
) -> None:
    bad_token = token_factory(private_pem=other_rsa_keypair.private_pem)
    response = client.get("/api/auth/me", headers={"Authorization": f"Bearer {bad_token}"})
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid or expired Clerk token"


def test_protected_route_rejects_missing_subject(
    client: TestClient,
    token_factory: Callable[..., str],
) -> None:
    no_sub_token = token_factory(sub=None)
    response = client.get("/api/auth/me", headers={"Authorization": f"Bearer {no_sub_token}"})
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid or expired Clerk token"


def test_protected_route_rejects_invalid_authorized_party(
    client: TestClient,
    token_factory: Callable[..., str],
) -> None:
    bad_azp_token = token_factory(azp="https://malicious.example.com")
    response = client.get("/api/auth/me", headers={"Authorization": f"Bearer {bad_azp_token}"})
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid authorized party"


def test_protected_route_rejects_invalid_issuer(
    client: TestClient,
    token_factory: Callable[..., str],
) -> None:
    bad_iss_token = token_factory(issuer="https://wrong-issuer.example.com")
    response = client.get("/api/auth/me", headers={"Authorization": f"Bearer {bad_iss_token}"})
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid or expired Clerk token"


def test_jwks_client_resolution(
    rsa_keypair: RSAKeyPair,
    token_factory: Callable[..., str],
) -> None:
    class StubJWKClient:
        def get_signing_key_from_jwt(self, token: str) -> SimpleNamespace:
            assert token
            return SimpleNamespace(key=rsa_keypair.public_pem)

    verifier = ClerkJWTVerifier(
        issuer="https://clerk.canvasflow.test",
        authorized_parties=["http://localhost:3000"],
        jwk_client=StubJWKClient(),  # type: ignore[arg-type]
    )
    app = create_app(settings=Settings(), verifier=verifier)
    jwks_client = TestClient(app)

    token = token_factory(headers={"kid": "test-kid"})
    response = jwks_client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200
    assert response.json()["user_id"] == "user_2abc123"


def test_unconfigured_verifier_returns_503_when_token_provided(
    unconfigured_client: TestClient,
    token_factory: Callable[..., str],
) -> None:
    token = token_factory()
    response = unconfigured_client.get(
        "/api/auth/me",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 503
    assert response.json()["detail"] == "Clerk JWT verification is not configured"


def test_settings_parses_comma_separated_cors_origins() -> None:
    settings = Settings(
        cors_origins="https://a.example.com, https://b.example.com",  # type: ignore[arg-type]
    )
    assert settings.cors_origins == ["https://a.example.com", "https://b.example.com"]
