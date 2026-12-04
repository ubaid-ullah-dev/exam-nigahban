"""Live camera wall hardening (Phase L5): connection helpers, limits."""

import pytest

from app.core.config import settings
from app.services.live_ice import ice_servers_for, turn_credentials
from app.websocket.live_relay import MAX_WATCHES_PER_ADMIN, LiveRelay, _RateLimiter


def _token(client, username, password):
    return client.post("/api/auth/login", json={"username": username, "password": password}).json()["access_token"]


class _FakeSocket:
    def __init__(self):
        self.sent = []

    async def send_json(self, message):
        self.sent.append(message)

    async def close(self):
        pass


def test_default_ice_servers_use_public_stun(monkeypatch):
    for name in ("live_stun_urls", "live_turn_urls", "live_turn_secret", "live_turn_username", "live_turn_password"):
        monkeypatch.setattr(settings, name, None)
    assert ice_servers_for("user1") == [{"urls": ["stun:stun.l.google.com:19302"]}]


def test_stun_can_be_disabled(monkeypatch):
    monkeypatch.setattr(settings, "live_stun_urls", "none")
    monkeypatch.setattr(settings, "live_turn_urls", None)
    assert ice_servers_for("user1") == []


def test_turn_gets_time_limited_credentials(monkeypatch):
    monkeypatch.setattr(settings, "live_stun_urls", "stun:stun.example.com:3478")
    monkeypatch.setattr(settings, "live_turn_urls", "turn:turn.example.com:3478, turns:turn.example.com:5349")
    monkeypatch.setattr(settings, "live_turn_secret", "s3cret")
    servers = ice_servers_for("user7")
    turn = servers[1]
    assert turn["urls"] == ["turn:turn.example.com:3478", "turns:turn.example.com:5349"]
    expiry, user = turn["username"].split(":")
    assert user == "user7" and int(expiry) > 0
    assert turn["credential"] == turn_credentials("s3cret", "user7", settings.live_turn_ttl_seconds, now=int(expiry) - settings.live_turn_ttl_seconds)[1]


def test_turn_credentials_follow_the_turn_rest_scheme():
    username, credential = turn_credentials("secret", "user1", 3600, now=1_000_000)
    assert username == "1003600:user1"
    assert credential == "1YhyDLRb/Wtutf13UOTLdt2CFLI="


def test_ice_servers_endpoint_needs_a_signed_in_user(client, student_user):
    assert client.get("/api/live/ice-servers").status_code == 401
    token = _token(client, "student1", "studentpass123")
    body = client.get("/api/live/ice-servers", headers={"Authorization": f"Bearer {token}"}).json()
    assert isinstance(body["ice_servers"], list)


def test_rate_limiter_allows_bursts_then_throttles():
    limiter = _RateLimiter(per_sec=10, burst=5)
    assert all(limiter.allow("k", now=0.0) for _ in range(5))
    assert limiter.allow("k", now=0.0) is False
    # Refills over time.
    assert limiter.allow("k", now=0.2) is True


@pytest.mark.anyio
async def test_one_admin_can_watch_a_limited_number_of_candidates():
    relay = LiveRelay()
    viewer = await relay.add_admin(1, _FakeSocket())
    for session_id in range(MAX_WATCHES_PER_ADMIN + 1):
        await relay.add_student(session_id, 10, _FakeSocket(), live_on=True)
    results = [await relay.watch(viewer, sid, lambda _e: True) for sid in range(MAX_WATCHES_PER_ADMIN + 1)]
    assert results[:MAX_WATCHES_PER_ADMIN] == [None] * MAX_WATCHES_PER_ADMIN
    assert results[-1] == "too_many_streams"
