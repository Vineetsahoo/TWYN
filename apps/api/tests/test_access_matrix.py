"""Who may call what, for every route the app exposes.

The list comes from the app itself, so a new endpoint fails here until someone decides who may
call it and adds it to a set below.
"""

from __future__ import annotations

import re

import pytest

from app.main import app
from tests.utils import auth, client

OPEN = {
    ("GET", "/"),
    ("GET", "/healthz"),
    ("GET", "/readyz"),
    ("GET", "/api/v1/healthz"),
    ("GET", "/api/v1/readyz"),
    ("POST", "/api/v1/auth/login"),
    # Signing in through the identity provider happens before there is a session.
    ("GET", "/api/v1/auth/sso/config"),
    ("GET", "/api/v1/auth/sso/login"),
    ("GET", "/api/v1/auth/sso/callback"),
    ("POST", "/api/v1/auth/sso/exchange"),
}
ADMIN = {
    ("PUT", "/api/v1/policies/tfs-threshold"),
    ("PUT", "/api/v1/policies/weights"),
    ("PUT", "/api/v1/policies/escalation-rules"),
    ("POST", "/api/v1/decisions/{decision_id}/override"),
    ("GET", "/api/v1/users"),
    ("POST", "/api/v1/users"),
    ("PATCH", "/api/v1/users/{user_id}"),
    ("POST", "/api/v1/users/{user_id}/password"),
}
APPROVER = {
    ("POST", "/api/v1/incidents"),
    ("POST", "/api/v1/incidents/{incident_id}/cancel"),
    ("POST", "/api/v1/incidents/{incident_id}/diagnosis/steps"),
    ("POST", "/api/v1/incidents/{incident_id}/proposals"),
    ("POST", "/api/v1/proposals/{proposal_id}/dry-run"),
    ("POST", "/api/v1/twin/resync"),
    ("POST", "/api/v1/decisions/{decision_id}/approve"),
    ("POST", "/api/v1/decisions/{decision_id}/reject"),
    ("POST", "/api/v1/promotions/{promotion_id}/rollback"),
}
ANY_USER_WRITE = {
    ("POST", "/api/v1/auth/refresh"),
    ("POST", "/api/v1/auth/logout"),
    ("POST", "/api/v1/auth/password"),
}

ROUTES = sorted(
    (method.upper(), path) for path, ops in app.openapi()["paths"].items() for method in ops
)
BODY = {
    "/api/v1/incidents": {"service": "svc", "cluster": "prod-eu-1"},
    "/api/v1/users": {"username": "x"},
    "/api/v1/users/{user_id}/password": {"generate": True},
    "/api/v1/auth/password": {"currentPassword": "x", "newPassword": "y"},
    "/api/v1/policies/tfs-threshold": {"tfsThreshold": 0.8},
    "/api/v1/policies/weights": {
        "weights": {"traffic": 0.3, "configParity": 0.3, "dataFreshness": 0.2, "stability": 0.2}
    },
    "/api/v1/policies/escalation-rules": {"escalationSlaMinutes": 15},
    "/api/v1/decisions/{decision_id}/override": {"verdict": "rejected", "reason": "testing"},
    "/api/v1/decisions/{decision_id}/reject": {"reason": "testing"},
    "/api/v1/incidents/{incident_id}/diagnosis/steps": {"action": "x"},
    "/api/v1/incidents/{incident_id}/proposals": {
        "rootCause": "testing",
        "confidence": 0.5,
        "actionType": "scale",
    },
}


def call(method: str, path: str, headers=None) -> int:
    url = re.sub(r"\{\w+\}", "no-such-id", path)
    return client.request(method, url, headers=headers, json=BODY.get(path)).status_code


@pytest.mark.parametrize("method,path", [r for r in ROUTES if r not in OPEN])
def test_signing_in_is_required(method, path):
    assert call(method, path) in (401, 403)
    assert call(method, path, {"Authorization": "Bearer forged.token.here"}) == 401


@pytest.mark.parametrize("method,path", sorted(ADMIN | APPROVER))
def test_viewers_are_kept_out(method, path):
    assert call(method, path, auth("viewer")) == 403


@pytest.mark.parametrize("method,path", sorted(ADMIN))
def test_admin_only(method, path):
    assert call(method, path, auth("approver")) == 403
    assert call(method, path, auth("admin")) != 403


@pytest.mark.parametrize("method,path", sorted(APPROVER))
def test_approvers_and_admins(method, path):
    assert call(method, path, auth("approver")) not in (401, 403)
    assert call(method, path, auth("admin")) not in (401, 403)


@pytest.mark.parametrize(
    "method,path", [r for r in ROUTES if r[0] == "GET" and r not in OPEN | ADMIN]
)
def test_every_signed_in_user_can_read(method, path):
    assert call(method, path, auth("viewer")) in (200, 404)


def test_every_write_has_a_rule():
    writes = {r for r in ROUTES if r[0] != "GET"}
    ruled = {r for r in OPEN | ADMIN | APPROVER | ANY_USER_WRITE if r[0] != "GET"}
    assert writes == ruled
