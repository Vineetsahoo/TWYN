"""Single sign-on against a fake OpenID Connect provider."""

from __future__ import annotations

import base64
import hashlib
import time
from urllib.parse import parse_qs, unquote, urlparse

import httpx
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from jose import jwk
from jose import jwt as jose_jwt

from app.core import oidc
from app.db.store import store
from tests.utils import client

ISSUER = "https://idp.example"
CLIENT = "twyn-test"


class FakeIdp:
    def __init__(self) -> None:
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        self.pem = key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        ).decode()
        pub = (
            key.public_key()
            .public_bytes(
                serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
            )
            .decode()
        )
        self.jwk = {**jwk.construct(pub, "RS256").to_dict(), "kid": "k1", "use": "sig"}
        self.codes: dict[str, dict] = {}
        self.claims: dict = {}
        self.sign_with = self.pem

    def handler(self, request: httpx.Request) -> httpx.Response:
        p = request.url.path
        if p == "/.well-known/openid-configuration":
            return httpx.Response(
                200,
                json={
                    "issuer": ISSUER,
                    "authorization_endpoint": f"{ISSUER}/authorize",
                    "token_endpoint": f"{ISSUER}/token",
                    "jwks_uri": f"{ISSUER}/jwks",
                },
            )
        if p == "/jwks":
            return httpx.Response(200, json={"keys": [self.jwk]})
        if p == "/token":
            form = parse_qs(request.content.decode())
            grant = self.codes.pop(form["code"][0], None)
            if not grant:
                return httpx.Response(400, json={"error": "invalid_grant"})
            challenge = (
                base64.urlsafe_b64encode(hashlib.sha256(form["code_verifier"][0].encode()).digest())
                .rstrip(b"=")
                .decode()
            )
            if challenge != grant["challenge"]:
                return httpx.Response(400, json={"error": "invalid_grant", "why": "pkce"})
            now = int(time.time())
            claims = {
                "iss": ISSUER,
                "aud": CLIENT,
                "iat": now,
                "exp": now + 300,
                "nonce": grant["nonce"],
                **self.claims,
            }
            tok = jose_jwt.encode(claims, self.sign_with, algorithm="RS256", headers={"kid": "k1"})
            return httpx.Response(200, json={"id_token": tok, "token_type": "Bearer"})
        return httpx.Response(404)

    def authorize(self, url: str) -> tuple[str, str]:
        """Play the provider's login page: approve and return (code, state)."""
        q = parse_qs(urlparse(url).query)
        code = f"code-{len(self.codes)}-{time.time()}"
        self.codes[code] = {"nonce": q["nonce"][0], "challenge": q["code_challenge"][0]}
        assert q["code_challenge_method"] == ["S256"]
        return code, q["state"][0]


@pytest.fixture
def idp(monkeypatch):
    fake = FakeIdp()
    oidc._cache.clear()
    monkeypatch.setattr(oidc, "transport", httpx.MockTransport(fake.handler))
    for k, v in {
        "TWYN_OIDC_ISSUER": ISSUER,
        "TWYN_OIDC_CLIENT_ID": CLIENT,
        "TWYN_OIDC_CLIENT_SECRET": "s3cret",
        "TWYN_WEB_URL": "http://web.test",
        "TWYN_OIDC_PROVIDER_NAME": "Acme SSO",
        "TWYN_OIDC_ADMIN_GROUPS": "twyn-admins",
        "TWYN_OIDC_APPROVER_GROUPS": "sre",
        "TWYN_OIDC_DEFAULT_CLUSTERS": "prod-eu-1",
        "TWYN_OIDC_ALLOWED_DOMAINS": "acme.com",
    }.items():
        monkeypatch.setenv(k, v)
    yield fake
    oidc._cache.clear()


def _sign_in(idp: FakeIdp, return_to: str = "/incidents") -> dict:
    r = client.get(f"/api/v1/auth/sso/login?returnTo={return_to}", follow_redirects=False)
    assert r.status_code == 302 and r.headers["location"].startswith(f"{ISSUER}/authorize")
    code, state = idp.authorize(r.headers["location"])
    cb = client.get(f"/api/v1/auth/sso/callback?code={code}&state={state}", follow_redirects=False)
    assert cb.status_code == 302
    loc = cb.headers["location"]
    assert loc.startswith("http://web.test/login#")
    return {k: unquote(v[0]) for k, v in parse_qs(urlparse(loc).fragment).items()}


def test_config_is_off_without_settings():
    assert client.get("/api/v1/auth/sso/config").json()["enabled"] is False
    assert client.get("/api/v1/auth/sso/login", follow_redirects=False).status_code == 404


def test_full_sign_in_creates_a_user_with_mapped_role(idp):
    assert client.get("/api/v1/auth/sso/config").json() == {
        "enabled": True,
        "providerName": "Acme SSO",
    }
    idp.claims = {
        "sub": "u-1",
        "email": "dana@acme.com",
        "email_verified": True,
        "name": "Dana Q",
        "groups": ["sre"],
    }
    frag = _sign_in(idp)
    assert frag["returnTo"] == "/incidents" and "sso_code" in frag
    tok = client.post("/api/v1/auth/sso/exchange", json={"code": frag["sso_code"]})
    assert tok.status_code == 200
    me = client.get(
        "/api/v1/auth/me", headers={"Authorization": f"Bearer {tok.json()['accessToken']}"}
    ).json()
    assert me["username"] == "dana@acme.com" and me["role"] == "approver"
    assert me["clusters"] == ["prod-eu-1"] and me["displayName"] == "Dana Q"
    # The code works once only
    assert (
        client.post("/api/v1/auth/sso/exchange", json={"code": frag["sso_code"]}).status_code == 401
    )


def test_role_follows_the_provider_groups(idp):
    idp.claims = {"sub": "u-2", "email": "lee@acme.com", "groups": ["sre"]}
    _sign_in(idp)
    idp.claims["groups"] = ["twyn-admins"]
    _sign_in(idp)
    assert store.get_user_by_username("lee@acme.com").role.value == "admin"
    assert len([u for u in store.list_users() if u.username == "lee@acme.com"]) == 1


@pytest.mark.parametrize(
    "claims,msg",
    [
        ({"sub": "x", "email": "eve@evil.com"}, "isn't allowed"),
        ({"sub": "x", "email": "eve@acme.com", "email_verified": False}, "no verified email"),
    ],
)
def test_domain_rules(idp, claims, msg):
    idp.claims = claims
    frag = _sign_in(idp)
    assert msg in frag["sso_error"] and "sso_code" not in frag


def test_token_signed_by_someone_else_is_refused(idp):
    other = FakeIdp()
    idp.sign_with = other.pem
    idp.claims = {"sub": "x", "email": "a@acme.com"}
    assert "didn't verify" in _sign_in(idp)["sso_error"]


def test_state_must_match_the_cookie(idp):
    r = client.get("/api/v1/auth/sso/login", follow_redirects=False)
    code, _ = idp.authorize(r.headers["location"])
    cb = client.get(f"/api/v1/auth/sso/callback?code={code}&state=forged", follow_redirects=False)
    assert "didn't match" in unquote(cb.headers["location"])


def test_return_path_cannot_leave_the_site(idp):
    idp.claims = {"sub": "u-3", "email": "r@acme.com"}
    assert _sign_in(idp, return_to="//evil.com")["returnTo"] == "/"


def test_deactivated_users_cannot_sign_in(idp):
    idp.claims = {"sub": "u-4", "email": "gone@acme.com"}
    _sign_in(idp)
    store.set_user_active(store.get_user_by_username("gone@acme.com").id, False)
    assert "deactivated" in _sign_in(idp)["sso_error"]


def test_no_auto_create(idp, monkeypatch):
    monkeypatch.setenv("TWYN_OIDC_AUTO_CREATE", "false")
    idp.claims = {"sub": "u-5", "email": "new@acme.com"}
    assert "ask an admin" in _sign_in(idp)["sso_error"]
