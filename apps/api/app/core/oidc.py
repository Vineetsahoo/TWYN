"""Single sign-on with any OpenID Connect provider (Google, Okta, Microsoft Entra, Keycloak...).

Authorization-code flow with PKCE, run by the API so the client secret never reaches the
browser:

1. ``GET /auth/sso/login`` sends the browser to the provider. The PKCE verifier, ``state``
   and ``nonce`` travel in a short-lived signed, HttpOnly cookie, so any replica can finish.
2. The provider returns to ``GET /auth/sso/callback``. The API exchanges the code, verifies
   the ID token (signature from the provider's JWKS, issuer, audience, nonce, expiry), maps
   the person to a Twyn user, and sends the browser to the dashboard with a one-time code
   in the URL fragment (never sent to a server, valid 60 seconds, usable once).
3. The dashboard trades that code for a session token at ``POST /auth/sso/exchange``.

Off unless ``TWYN_OIDC_ISSUER`` and ``TWYN_OIDC_CLIENT_ID`` are set.
"""

from __future__ import annotations

import base64
import hashlib
import os
import secrets
import time
from dataclasses import dataclass, field
from typing import Any, Optional

import httpx
from jose import jwt as jose_jwt

from app.core.config import settings
from app.models.auth import UserRole


def _list(name: str) -> list[str]:
    return [x.strip() for x in os.getenv(name, "").split(",") if x.strip()]


@dataclass
class OidcSettings:
    issuer: str = ""
    client_id: str = ""
    client_secret: str = ""
    redirect_uri: str = ""
    web_url: str = ""
    provider_name: str = "single sign-on"
    scopes: str = "openid email profile"
    role_claim: str = "groups"
    admin_groups: list[str] = field(default_factory=list)
    approver_groups: list[str] = field(default_factory=list)
    default_clusters: list[str] = field(default_factory=list)
    allowed_domains: list[str] = field(default_factory=list)
    auto_create: bool = True
    sync_roles: bool = True

    @property
    def enabled(self) -> bool:
        return bool(self.issuer and self.client_id)

    @classmethod
    def from_env(cls) -> "OidcSettings":
        b = lambda n, d: os.getenv(n, str(d)).lower() in ("1", "true", "yes", "on")  # noqa: E731
        return cls(
            issuer=os.getenv("TWYN_OIDC_ISSUER", "").rstrip("/"),
            client_id=os.getenv("TWYN_OIDC_CLIENT_ID", ""),
            client_secret=os.getenv("TWYN_OIDC_CLIENT_SECRET", ""),
            redirect_uri=os.getenv(
                "TWYN_OIDC_REDIRECT_URI", "http://localhost:8000/api/v1/auth/sso/callback"
            ),
            web_url=os.getenv("TWYN_WEB_URL", settings.CORS_ORIGINS[0]).rstrip("/"),
            provider_name=os.getenv("TWYN_OIDC_PROVIDER_NAME", "single sign-on"),
            scopes=os.getenv("TWYN_OIDC_SCOPES", "openid email profile"),
            role_claim=os.getenv("TWYN_OIDC_ROLE_CLAIM", "groups"),
            admin_groups=_list("TWYN_OIDC_ADMIN_GROUPS"),
            approver_groups=_list("TWYN_OIDC_APPROVER_GROUPS"),
            default_clusters=_list("TWYN_OIDC_DEFAULT_CLUSTERS"),
            allowed_domains=[d.lower() for d in _list("TWYN_OIDC_ALLOWED_DOMAINS")],
            auto_create=b("TWYN_OIDC_AUTO_CREATE", True),
            sync_roles=b("TWYN_OIDC_SYNC_ROLES", True),
        )


def oidc_settings() -> OidcSettings:
    return OidcSettings.from_env()


class SsoError(Exception):
    """Sign-in failed; the message is safe to show the person."""


# Tests swap in an httpx.MockTransport.
transport: Optional[httpx.AsyncBaseTransport] = None

_cache: dict[str, tuple[float, dict]] = {}
CACHE_SECONDS = 3600


async def _get_json(url: str) -> dict:
    async with httpx.AsyncClient(timeout=10, transport=transport) as c:
        r = await c.get(url)
        r.raise_for_status()
        return r.json()


async def discovery(s: OidcSettings) -> dict:
    key = f"disc:{s.issuer}"
    hit = _cache.get(key)
    if hit and hit[0] > time.time():
        return hit[1]
    try:
        doc = await _get_json(f"{s.issuer}/.well-known/openid-configuration")
    except (httpx.HTTPError, ValueError) as e:
        raise SsoError(f"Couldn't reach the sign-in provider ({e.__class__.__name__})")
    if doc.get("issuer", "").rstrip("/") != s.issuer:
        raise SsoError("The sign-in provider's issuer doesn't match TWYN_OIDC_ISSUER")
    _cache[key] = (time.time() + CACHE_SECONDS, doc)
    return doc


async def _jwks(uri: str, force: bool = False) -> dict:
    key = f"jwks:{uri}"
    hit = _cache.get(key)
    if hit and hit[0] > time.time() and not force:
        return hit[1]
    keys = await _get_json(uri)
    _cache[key] = (time.time() + CACHE_SECONDS, keys)
    return keys


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


@dataclass
class LoginStart:
    url: str
    cookie: str


STATE_COOKIE = "twyn_sso"
STATE_SECONDS = 600
CODE_SECONDS = 60


def _safe_return(path: Optional[str]) -> str:
    # Only same-site paths: never an open redirect.
    if not path or not path.startswith("/") or path.startswith("//") or "\\" in path:
        return "/"
    return path


async def start_login(s: OidcSettings, return_to: Optional[str]) -> LoginStart:
    doc = await discovery(s)
    verifier = _b64(secrets.token_bytes(32))
    challenge = _b64(hashlib.sha256(verifier.encode()).digest())
    state, nonce = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
    cookie = jose_jwt.encode(
        {
            "purpose": "sso_state",
            "state": state,
            "nonce": nonce,
            "verifier": verifier,
            "returnTo": _safe_return(return_to),
            "exp": int(time.time()) + STATE_SECONDS,
        },
        settings.SECRET_KEY,
        algorithm="HS256",
    )
    q = httpx.QueryParams(
        {
            "response_type": "code",
            "client_id": s.client_id,
            "redirect_uri": s.redirect_uri,
            "scope": s.scopes,
            "state": state,
            "nonce": nonce,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
    )
    return LoginStart(url=f"{doc['authorization_endpoint']}?{q}", cookie=cookie)


def read_state(cookie: Optional[str], state: str) -> dict:
    if not cookie:
        raise SsoError("Sign-in took too long or cookies are blocked; try again")
    try:
        data = jose_jwt.decode(cookie, settings.SECRET_KEY, algorithms=["HS256"])
    except Exception:
        raise SsoError("Sign-in took too long; try again")
    if data.get("purpose") != "sso_state" or not secrets.compare_digest(data["state"], state or ""):
        raise SsoError("Sign-in request didn't match; try again")
    return data


async def finish_login(s: OidcSettings, code: str, st: dict) -> dict:
    """Exchange the code and return the verified ID token claims."""
    doc = await discovery(s)
    form = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": s.redirect_uri,
        "client_id": s.client_id,
        "code_verifier": st["verifier"],
    }
    auth = (s.client_id, s.client_secret) if s.client_secret else None
    try:
        async with httpx.AsyncClient(timeout=10, transport=transport) as c:
            r = await c.post(
                doc["token_endpoint"], data=form, auth=auth, headers={"Accept": "application/json"}
            )
        tokens = r.json()
    except (httpx.HTTPError, ValueError):
        raise SsoError("Couldn't reach the sign-in provider")
    if r.status_code >= 400 or "id_token" not in tokens:
        raise SsoError(
            f"The sign-in provider refused the sign-in ({tokens.get('error', r.status_code)})"
        )
    return await verify_id_token(
        s, doc, tokens["id_token"], st["nonce"], tokens.get("access_token")
    )


async def verify_id_token(
    s: OidcSettings, doc: dict, id_token: str, nonce: str, access_token: Optional[str]
) -> dict:
    header = jose_jwt.get_unverified_header(id_token)
    if header.get("alg", "").upper().startswith("HS") or header.get("alg") == "none":
        raise SsoError("The sign-in provider used an unsupported signature")
    keys = await _jwks(doc["jwks_uri"])
    if header.get("kid") and not any(k.get("kid") == header["kid"] for k in keys.get("keys", [])):
        keys = await _jwks(doc["jwks_uri"], force=True)  # provider rotated its keys
    try:
        claims = jose_jwt.decode(
            id_token,
            keys,
            algorithms=[header.get("alg", "RS256")],
            audience=s.client_id,
            issuer=doc["issuer"],
            access_token=access_token,
            options={"verify_at_hash": access_token is not None},
        )
    except Exception as e:
        raise SsoError(f"The sign-in provider's token didn't verify ({e.__class__.__name__})")
    if not secrets.compare_digest(str(claims.get("nonce", "")), nonce):
        raise SsoError("Sign-in request didn't match; try again")
    return claims


@dataclass
class Person:
    subject: str
    username: str
    display_name: str
    role: UserRole
    clusters: list[str]


def map_claims(s: OidcSettings, claims: dict[str, Any]) -> Person:
    email = str(claims.get("email") or "").lower()
    if s.allowed_domains:
        if not email or claims.get("email_verified") is False:
            raise SsoError("Your account has no verified email address")
        if email.rsplit("@", 1)[-1] not in s.allowed_domains:
            raise SsoError("Your organisation isn't allowed to sign in here")
    raw = claims.get(s.role_claim) or []
    groups = {raw} if isinstance(raw, str) else {str(g) for g in raw}
    if groups & set(s.admin_groups):
        role = UserRole.ADMIN
    elif groups & set(s.approver_groups):
        role = UserRole.APPROVER
    else:
        role = UserRole.VIEWER
    username = email or str(claims.get("preferred_username") or claims["sub"])
    name = str(claims.get("name") or claims.get("preferred_username") or username)
    return Person(
        subject=f"{claims['iss']}|{claims['sub']}",
        username=username,
        display_name=name,
        role=role,
        clusters=list(s.default_clusters),
    )


def one_time_code(user_id: str) -> str:
    return jose_jwt.encode(
        {
            "purpose": "sso_code",
            "sub": user_id,
            "jti": secrets.token_hex(16),
            "exp": int(time.time()) + CODE_SECONDS,
        },
        settings.SECRET_KEY,
        algorithm="HS256",
    )


def read_code(code: str) -> tuple[str, str, float]:
    try:
        data = jose_jwt.decode(code, settings.SECRET_KEY, algorithms=["HS256"])
    except Exception:
        raise SsoError("Sign-in link expired; try again")
    if data.get("purpose") != "sso_code":
        raise SsoError("Not a sign-in code")
    return data["sub"], data["jti"], float(data["exp"])
