"""Connection helpers (ICE servers) for the live camera wall.

Browsers on the same network connect directly. Across networks (home
connections, strict firewalls) they need a STUN server to find their
public address and, behind some firewalls, a TURN relay that forwards the
video. These are configured on the server, not built into the frontend, so
TURN secrets never ship to browsers:

  LIVE_STUN_URLS      comma-separated, default stun:stun.l.google.com:19302
                      (set to "none" to use no STUN server at all)
  LIVE_TURN_URLS      comma-separated, e.g. turn:turn.example.com:3478
  LIVE_TURN_SECRET    shared secret of the TURN server (coturn
                      "use-auth-secret"); each user gets credentials that
                      expire after LIVE_TURN_TTL_SECONDS
  LIVE_TURN_USERNAME / LIVE_TURN_PASSWORD
                      fixed credentials instead, for TURN providers that
                      do not support time-limited ones
"""

import base64
import hashlib
import hmac
import time

from app.core.config import settings

DEFAULT_STUN = "stun:stun.l.google.com:19302"


def _split(value: str | None) -> list[str]:
    return [part.strip() for part in (value or "").split(",") if part.strip()]


def turn_credentials(secret: str, user_key: str, ttl_seconds: int, now: float | None = None) -> tuple[str, str]:
    """Time-limited TURN credentials (the TURN REST API scheme coturn uses):
    username = "<expiry>:<user>", password = base64(HMAC-SHA1(secret, username))."""
    expiry = int((now if now is not None else time.time()) + ttl_seconds)
    username = f"{expiry}:{user_key}"
    digest = hmac.new(secret.encode(), username.encode(), hashlib.sha1).digest()
    return username, base64.b64encode(digest).decode()


def ice_servers_for(user_key: str) -> list[dict]:
    servers: list[dict] = []

    stun = settings.live_stun_urls
    if stun is None:
        stun_urls = [DEFAULT_STUN]
    elif stun.strip().lower() == "none":
        stun_urls = []
    else:
        stun_urls = _split(stun)
    if stun_urls:
        servers.append({"urls": stun_urls})

    turn_urls = _split(settings.live_turn_urls)
    if turn_urls:
        if settings.live_turn_secret:
            username, credential = turn_credentials(
                settings.live_turn_secret, user_key, settings.live_turn_ttl_seconds
            )
            servers.append({"urls": turn_urls, "username": username, "credential": credential})
        elif settings.live_turn_username and settings.live_turn_password:
            servers.append(
                {"urls": turn_urls, "username": settings.live_turn_username, "credential": settings.live_turn_password}
            )
    return servers
