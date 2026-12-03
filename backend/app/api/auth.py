"""Operator authentication and public rate limiting."""

from __future__ import annotations

import hashlib
import hmac
import time
from collections import defaultdict, deque
from threading import Lock
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from ..config import Settings
from ..schemas import AuthSessionOut, LoginRequest
from .deps import SettingsDep

SESSION_COOKIE = "ci_intel_session"

router = APIRouter(prefix="/auth", tags=["auth"])


def _sign_session(secret: str) -> str:
    return hmac.new(secret.encode("utf-8"), b"ci_intel_operator_v1", hashlib.sha256).hexdigest()


def is_operator_authenticated(request: Request, settings: Settings) -> bool:
    if not settings.auth_required:
        return True
    if not settings.admin_token:
        return False

    auth_header = request.headers.get("Authorization") or ""
    if auth_header.startswith("Bearer "):
        token = auth_header.removeprefix("Bearer ").strip()
        if hmac.compare_digest(token, settings.admin_token):
            return True

    cookie_val = request.cookies.get(SESSION_COOKIE)
    if cookie_val and hmac.compare_digest(cookie_val, _sign_session(settings.admin_token)):
        return True

    return False


def require_operator(request: Request, settings: SettingsDep) -> None:
    if not is_operator_authenticated(request, settings):
        raise HTTPException(status_code=401, detail="Operator authentication required.")


OperatorDep = Annotated[None, Depends(require_operator)]


def rate_limit_predict(request: Request, settings: SettingsDep) -> None:
    limit = settings.predict_rate_limit_per_min
    if limit <= 0:
        return
    if not hasattr(request.app.state, "rate_lock"):
        request.app.state.rate_lock = Lock()
        request.app.state.rate_buckets = defaultdict(deque)
    client_ip = request.client.host if request.client else "unknown"
    now = time.monotonic()
    cutoff = now - 60.0
    with request.app.state.rate_lock:
        bucket = request.app.state.rate_buckets[client_ip]
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= limit:
            raise HTTPException(
                status_code=429,
                detail="Rate limit exceeded for ad-hoc predictions. Please try again in a minute.",
            )
        bucket.append(now)


@router.get("/session", response_model=AuthSessionOut)
def get_session_status(request: Request, settings: SettingsDep) -> AuthSessionOut:
    return AuthSessionOut(
        auth_required=settings.auth_required,
        authenticated=is_operator_authenticated(request, settings),
    )


@router.post("/login", response_model=AuthSessionOut)
def login(body: LoginRequest, response: Response, settings: SettingsDep) -> AuthSessionOut:
    if not settings.auth_required:
        return AuthSessionOut(auth_required=False, authenticated=True)
    if not settings.admin_token or not hmac.compare_digest(body.token, settings.admin_token):
        raise HTTPException(status_code=401, detail="Invalid operator token.")
    response.set_cookie(
        key=SESSION_COOKIE,
        value=_sign_session(settings.admin_token),
        httponly=True,
        samesite="lax",
        max_age=60 * 60 * 24 * 7,
    )
    return AuthSessionOut(auth_required=True, authenticated=True)


@router.post("/logout", response_model=AuthSessionOut)
def logout(response: Response, settings: SettingsDep) -> AuthSessionOut:
    response.delete_cookie(key=SESSION_COOKIE)
    return AuthSessionOut(auth_required=settings.auth_required, authenticated=not settings.auth_required)
