"""User management: the admin API, sessions ending, and the CLI."""

from __future__ import annotations

from app.cli import main as cli
from app.db.store import store
from tests.utils import auth, client, get_token


def _create(**body):
    return client.post("/api/v1/users", headers=auth("admin"), json={"role": "viewer", **body})


def test_only_admins_manage_users():
    assert client.get("/api/v1/users", headers=auth("approver")).status_code == 403
    users = client.get("/api/v1/users", headers=auth("admin")).json()
    assert {u["username"] for u in users} >= {"admin", "approver", "viewer"}
    assert all(u["active"] for u in users)


def test_create_with_generated_password_and_sign_in():
    r = _create(username="Kim", displayName="Kim L", clusters=["prod-eu-1"], generatePassword=True)
    assert r.status_code == 201
    pw = r.json()["password"]
    assert r.json()["user"]["username"] == "kim" and len(pw) >= 12
    assert get_token("kim", pw)
    assert _create(username="kim", password="x" * 12).status_code == 409
    assert _create(username="short", password="short").status_code == 422
    actions = {a.action for a in store.all_audit_entries("user")}
    assert "user.created" in actions


def test_deactivating_ends_sessions_at_once():
    uid = _create(username="temp", password="a-long-password").json()["user"]["id"]
    h = {"Authorization": f"Bearer {get_token('temp', 'a-long-password')}"}
    assert client.get("/api/v1/auth/me", headers=h).status_code == 200
    assert (
        client.patch(
            f"/api/v1/users/{uid}", headers=auth("admin"), json={"active": False}
        ).status_code
        == 200
    )
    assert client.get("/api/v1/auth/me", headers=h).status_code == 401
    bad = client.post(
        "/api/v1/auth/login", json={"username": "temp", "password": "a-long-password"}
    )
    assert bad.status_code == 401


def test_password_reset_ends_old_sessions():
    uid = store.get_user_by_username("viewer").id
    old = auth("viewer")
    r = client.post(f"/api/v1/users/{uid}/password", headers=auth("admin"), json={"generate": True})
    assert r.status_code == 200
    assert client.get("/api/v1/auth/me", headers=old).status_code == 401
    assert get_token("viewer", r.json()["password"])


def test_change_own_password():
    h = auth("approver")
    wrong = client.post(
        "/api/v1/auth/password",
        headers=h,
        json={"currentPassword": "nope", "newPassword": "a-brand-new-password"},
    )
    assert wrong.status_code == 403
    r = client.post(
        "/api/v1/auth/password",
        headers=h,
        json={"currentPassword": "demo-password", "newPassword": "a-brand-new-password"},
    )
    assert r.status_code == 200
    assert client.get("/api/v1/auth/me", headers=h).status_code == 401  # old token ended
    fresh = {"Authorization": f"Bearer {r.json()['accessToken']}"}
    assert client.get("/api/v1/auth/me", headers=fresh).status_code == 200


def test_admins_cannot_lock_themselves_or_the_last_admin_out():
    me = store.get_user_by_username("admin").id
    r = client.patch(f"/api/v1/users/{me}", headers=auth("admin"), json={"role": "viewer"})
    assert r.status_code == 409
    other = _create(username="admin2", role="admin", password="a-long-password").json()["user"][
        "id"
    ]
    h2 = {"Authorization": f"Bearer {get_token('admin2', 'a-long-password')}"}
    assert (
        client.patch(f"/api/v1/users/{me}", headers=h2, json={"role": "approver"}).status_code
        == 200
    )
    assert (
        client.patch(f"/api/v1/users/{other}", headers=h2, json={"active": False}).status_code
        == 409
    )


def test_role_change_applies_immediately():
    uid = store.get_user_by_username("viewer").id
    h = auth("viewer")
    client.patch(f"/api/v1/users/{uid}", headers=auth("admin"), json={"role": "approver"})
    assert client.get("/api/v1/auth/me", headers=h).json()["role"] == "approver"


def test_cli_creates_the_first_admin(capsys):
    assert (
        cli(
            [
                "create-user",
                "--username",
                "ops",
                "--role",
                "admin",
                "--clusters",
                "*",
                "--generate-password",
            ]
        )
        == 0
    )
    out = capsys.readouterr().out
    pw = out.split("shown once): ")[1].strip()
    me = client.get(
        "/api/v1/auth/me", headers={"Authorization": f"Bearer {get_token('ops', pw)}"}
    ).json()
    assert me["role"] == "admin" and me["clusters"] == ["*"]
    cli(["list-users"])
    assert "ops" in capsys.readouterr().out


def test_repeated_wrong_passwords_are_throttled():
    bad = {"username": "viewer", "password": "wrong-password"}
    for _ in range(10):
        assert client.post("/api/v1/auth/login", json=bad).status_code == 401
    assert client.post("/api/v1/auth/login", json=bad).status_code == 429
    # Even the right password waits out the window, so guessing can't continue
    good = {"username": "viewer", "password": "demo-password"}
    assert client.post("/api/v1/auth/login", json=good).status_code == 429
