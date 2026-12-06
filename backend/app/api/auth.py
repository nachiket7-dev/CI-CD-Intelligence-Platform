"""Authentication (admin token + encrypted GitHub OAuth), workspace resolution, and rate limiting."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from collections import defaultdict, deque
from dataclasses import dataclass
from threading import Lock
from typing import Annotated, Any
from urllib.parse import urlencode

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..clock import utcnow
from ..config import Settings
from ..db import get_session
from ..orm import Workspace
from ..schemas import AuthSessionOut, AuthUserOut, LoginRequest
from ..services_data import ensure_public_workspace
from .deps import SettingsDep

SESSION_COOKIE = "ci_intel_session"
OAUTH_STATE_COOKIE = "ci_intel_oauth_state"

router = APIRouter(prefix="/auth", tags=["auth"])
DB = Annotated[Session, Depends(get_session)]


@dataclass
class AuthContext:
    authenticated: bool
    is_admin: bool
    user: AuthUserOut | None = None
    workspace_id: int | None = None
    workspace_slug: str | None = None
    gh_token: str | None = None


def _fernet(settings: Settings) -> Fernet:
    secret = settings.session_secret or settings.admin_token or "dev-ci-intel-session-fallback"
    key = base64.urlsafe_b64encode(hashlib.sha256(secret.encode("utf-8")).digest())
    return Fernet(key)


def encrypt_session_payload(
    settings: Settings, payload: dict[str, Any], ttl_seconds: int = 60 * 60 * 24 * 7
) -> str:
    data = {**payload, "exp": int(time.time()) + ttl_seconds}
    raw = json.dumps(data, separators=(",", ":")).encode("utf-8")
    return _fernet(settings).encrypt(raw).decode("ascii")


def decrypt_session_payload(settings: Settings, token: str | None) -> dict[str, Any] | None:
    if not token:
        return None
    try:
        raw = _fernet(settings).decrypt(token.encode("ascii"))
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            return None
        exp = data.get("exp")
        if exp is None or float(exp) < time.time():
            return None
        return data
    except (InvalidToken, ValueError, TypeError):
        return None


def _sign_session(secret: str) -> str:
    return hmac.new(secret.encode("utf-8"), b"ci_intel_operator_v1", hashlib.sha256).hexdigest()


def _oauth_enabled(settings: Settings) -> bool:
    return bool(settings.github_client_id and settings.github_client_secret)


def get_auth_context(request: Request, settings: Settings) -> AuthContext:
    auth_header = request.headers.get("Authorization") or ""
    if auth_header.startswith("Bearer ") and settings.admin_token:
        token = auth_header.removeprefix("Bearer ").strip()
        if hmac.compare_digest(token, settings.admin_token):
            return AuthContext(authenticated=True, is_admin=True)

    cookie_val = request.cookies.get(SESSION_COOKIE)
    if cookie_val:
        data = decrypt_session_payload(settings, cookie_val)
        if data is not None:
            typ = data.get("typ")
            if typ == "admin" and (not settings.auth_required or settings.admin_token):
                return AuthContext(authenticated=True, is_admin=True)
            if typ == "github":
                login = str(data.get("login") or "")
                ws_slug = str(data.get("ws_slug") or "")
                uid = int(data["uid"])
                ws_id = int(data["ws_id"])
                is_admin = (not settings.auth_required) or bool(
                    settings.admin_github_login and login.lower() == settings.admin_github_login.lower()
                )
                user = AuthUserOut(
                    github_user_id=uid,
                    login=login,
                    avatar_url=data.get("avatar_url"),
                    workspace_slug=ws_slug,
                )
                return AuthContext(
                    authenticated=True,
                    is_admin=is_admin,
                    user=user,
                    workspace_id=ws_id,
                    workspace_slug=ws_slug,
                    gh_token=data.get("gh_token"),
                )
        if settings.admin_token and hmac.compare_digest(cookie_val, _sign_session(settings.admin_token)):
            return AuthContext(authenticated=True, is_admin=True)

    return AuthContext(
        authenticated=not settings.auth_required,
        is_admin=not settings.auth_required,
    )


def is_operator_authenticated(request: Request, settings: Settings) -> bool:
    return get_auth_context(request, settings).is_admin


def require_operator(request: Request, settings: SettingsDep) -> None:
    ctx = get_auth_context(request, settings)
    if not ctx.is_admin:
        if not ctx.authenticated:
            raise HTTPException(status_code=401, detail="Operator authentication required.")
        raise HTTPException(status_code=403, detail="Admin access required.")


OperatorDep = Annotated[None, Depends(require_operator)]


def resolve_workspace(
    db: Session,
    request: Request,
    settings: Settings,
    workspace: str | None = None,
    require_write: bool = False,
) -> tuple[Workspace, AuthContext]:
    ctx = get_auth_context(request, settings)
    if workspace is None or workspace == "public":
        ws = ensure_public_workspace(db)
        if require_write and settings.auth_required and not ctx.is_admin:
            if not ctx.authenticated:
                raise HTTPException(status_code=401, detail="Operator authentication required.")
            raise HTTPException(status_code=403, detail="Admin access required for public workspace.")
        return ws, ctx

    if workspace == "mine":
        if not ctx.authenticated or ctx.user is None or ctx.workspace_id is None:
            raise HTTPException(status_code=401, detail="Sign in with GitHub to access your workspace.")
        ws = db.get(Workspace, ctx.workspace_id)
        if ws is None:
            raise HTTPException(status_code=404, detail="Workspace not found.")
        return ws, ctx

    if not ctx.authenticated or ctx.user is None:
        raise HTTPException(status_code=401, detail="Sign in with GitHub to access this workspace.")
    if ctx.workspace_slug != workspace:
        raise HTTPException(status_code=403, detail="You do not have access to this workspace.")
    ws = db.scalar(select(Workspace).where(Workspace.slug == workspace))
    if ws is None:
        raise HTTPException(status_code=404, detail="Workspace not found.")
    return ws, ctx


def _resolve_read_workspace(
    request: Request,
    db: DB,
    settings: SettingsDep,
    workspace: str | None = Query(None),
) -> tuple[Workspace, AuthContext]:
    return resolve_workspace(db, request, settings, workspace=workspace, require_write=False)


def _resolve_write_workspace(
    request: Request,
    db: DB,
    settings: SettingsDep,
    workspace: str | None = Query(None),
) -> tuple[Workspace, AuthContext]:
    return resolve_workspace(db, request, settings, workspace=workspace, require_write=True)


ReadWorkspaceDep = Annotated[tuple[Workspace, AuthContext], Depends(_resolve_read_workspace)]
WriteWorkspaceDep = Annotated[tuple[Workspace, AuthContext], Depends(_resolve_write_workspace)]


def _client_ip(request: Request) -> str:
    xff = request.headers.get("X-Forwarded-For")
    if xff:
        first = xff.split(",")[0].strip()
        if first:
            return first
    xri = request.headers.get("X-Real-IP")
    if xri and xri.strip():
        return xri.strip()
    return request.client.host if request.client else "unknown"


def rate_limit_predict(request: Request, settings: SettingsDep) -> None:
    limit = settings.predict_rate_limit_per_min
    if limit <= 0:
        return
    if not hasattr(request.app.state, "rate_lock"):
        request.app.state.rate_lock = Lock()
        request.app.state.rate_buckets = defaultdict(deque)
    client_ip = _client_ip(request)
    now = time.monotonic()
    cutoff = now - 60.0
    with request.app.state.rate_lock:
        buckets = request.app.state.rate_buckets
        for ip in list(buckets.keys()):
            b = buckets[ip]
            while b and b[0] < cutoff:
                b.popleft()
            if not b and ip != client_ip:
                del buckets[ip]
        bucket = buckets[client_ip]
        if len(bucket) >= limit:
            raise HTTPException(
                status_code=429,
                detail="Rate limit exceeded for ad-hoc predictions. Please try again in a minute.",
            )
        bucket.append(now)


def _session_out(settings: Settings, ctx: AuthContext, active_workspace: str = "public") -> AuthSessionOut:
    return AuthSessionOut(
        auth_required=settings.auth_required,
        authenticated=ctx.authenticated,
        is_admin=ctx.is_admin,
        github_oauth_enabled=_oauth_enabled(settings),
        user=ctx.user,
        active_workspace=active_workspace,
    )


def _safe_next_url(next_url: str | None) -> str:
    if next_url and next_url.startswith("/") and not next_url.startswith("//"):
        return next_url
    return "/monitor?tab=integrations"


def _set_cookie(
    response: Response,
    settings: Settings,
    key: str,
    value: str,
    max_age: int,
) -> None:
    response.set_cookie(
        key=key,
        value=value,
        httponly=True,
        samesite="lax",
        secure=settings.public_base_url.startswith("https://"),
        max_age=max_age,
    )


def _get_oauth_client(request: Request) -> tuple[httpx.Client, bool]:
    injected = getattr(request.app.state, "oauth_http_client", None)
    if injected is not None:
        return injected, False
    return httpx.Client(timeout=15.0, follow_redirects=True), True


@router.get("/session", response_model=AuthSessionOut)
def get_session_status(
    request: Request, settings: SettingsDep, workspace: str | None = Query(None)
) -> AuthSessionOut:
    ctx = get_auth_context(request, settings)
    if workspace == "public":
        active_ws = "public"
    elif ctx.user is not None:
        active_ws = ctx.user.workspace_slug
    else:
        active_ws = "public"
    return _session_out(settings, ctx, active_workspace=active_ws)


@router.post("/login", response_model=AuthSessionOut)
def login(body: LoginRequest, response: Response, settings: SettingsDep) -> AuthSessionOut:
    if not settings.auth_required:
        return _session_out(settings, AuthContext(authenticated=True, is_admin=True))
    if not settings.admin_token or not hmac.compare_digest(body.token, settings.admin_token):
        raise HTTPException(status_code=401, detail="Invalid operator token.")
    _set_cookie(
        response,
        settings,
        SESSION_COOKIE,
        encrypt_session_payload(settings, {"typ": "admin"}),
        max_age=60 * 60 * 24 * 7,
    )
    return _session_out(settings, AuthContext(authenticated=True, is_admin=True))


@router.post("/logout", response_model=AuthSessionOut)
def logout(response: Response, settings: SettingsDep) -> AuthSessionOut:
    response.delete_cookie(key=SESSION_COOKIE)
    response.delete_cookie(key=OAUTH_STATE_COOKIE)
    return _session_out(
        settings,
        AuthContext(authenticated=not settings.auth_required, is_admin=not settings.auth_required),
        active_workspace="public",
    )


@router.get("/github/login")
def github_login(settings: SettingsDep, next: str = "/monitor?tab=integrations") -> RedirectResponse:
    if not _oauth_enabled(settings):
        raise HTTPException(status_code=503, detail="GitHub OAuth is not configured.")
    safe_next = _safe_next_url(next)
    nonce = secrets.token_urlsafe(24)
    state_cookie = encrypt_session_payload(settings, {"nonce": nonce, "next": safe_next}, ttl_seconds=600)
    redirect_uri = f"{settings.public_base_url}/api/auth/github/callback"
    params = urlencode(
        {
            "client_id": settings.github_client_id,
            "redirect_uri": redirect_uri,
            "scope": settings.github_oauth_scope,
            "state": nonce,
        }
    )
    resp = RedirectResponse(url=f"https://github.com/login/oauth/authorize?{params}", status_code=302)
    _set_cookie(resp, settings, OAUTH_STATE_COOKIE, state_cookie, max_age=600)
    return resp


@router.get("/github/callback")
def github_callback(
    request: Request,
    db: DB,
    settings: SettingsDep,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
) -> RedirectResponse:
    if not _oauth_enabled(settings):
        raise HTTPException(status_code=503, detail="GitHub OAuth is not configured.")
    if error or not code or not state:
        raise HTTPException(status_code=400, detail="GitHub OAuth authorization failed or was cancelled.")

    state_data = decrypt_session_payload(settings, request.cookies.get(OAUTH_STATE_COOKIE))
    if state_data is None or not hmac.compare_digest(str(state_data.get("nonce") or ""), state):
        raise HTTPException(status_code=400, detail="Invalid or expired OAuth state.")

    redirect_uri = f"{settings.public_base_url}/api/auth/github/callback"
    client, owns_client = _get_oauth_client(request)
    try:
        token_resp = client.post(
            "https://github.com/login/oauth/access_token",
            headers={"Accept": "application/json"},
            data={
                "client_id": settings.github_client_id,
                "client_secret": settings.github_client_secret,
                "code": code,
                "redirect_uri": redirect_uri,
            },
        )
        if token_resp.status_code != 200:
            raise HTTPException(status_code=401, detail="GitHub OAuth token exchange failed.")
        token_json = token_resp.json()
        access_token = token_json.get("access_token")
        if not access_token:
            raise HTTPException(status_code=401, detail="GitHub OAuth access token missing.")

        user_resp = client.get(
            "https://api.github.com/user",
            headers={
                "Authorization": f"Bearer {access_token}",
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        if user_resp.status_code != 200:
            raise HTTPException(status_code=401, detail="Failed to fetch GitHub user profile.")
        user_data = user_resp.json()
    finally:
        if owns_client:
            client.close()

    gh_id = int(user_data["id"])
    login = str(user_data["login"])
    avatar_url = str(user_data["avatar_url"])[:500] if user_data.get("avatar_url") else None

    ws = db.scalar(select(Workspace).where(Workspace.github_user_id == gh_id))
    if ws is None:
        ws = Workspace(
            slug=f"gh-{gh_id}",
            name=login[:120],
            github_user_id=gh_id,
            github_login=login[:80],
            avatar_url=avatar_url,
            webhook_secret=secrets.token_hex(24),
            model_mode="shared",
            created_at=utcnow(),
        )
        db.add(ws)
    else:
        ws.github_login = login[:80]
        ws.avatar_url = avatar_url
        if not ws.name:
            ws.name = login[:120]
        if not ws.webhook_secret:
            ws.webhook_secret = secrets.token_hex(24)
    db.commit()
    db.refresh(ws)

    session_payload = {
        "typ": "github",
        "uid": gh_id,
        "login": login,
        "avatar_url": avatar_url,
        "ws_id": ws.id,
        "ws_slug": ws.slug,
        "gh_token": access_token,
    }
    safe_next = _safe_next_url(str(state_data.get("next") or ""))
    resp = RedirectResponse(url=safe_next, status_code=302)
    _set_cookie(
        resp,
        settings,
        SESSION_COOKIE,
        encrypt_session_payload(settings, session_payload),
        max_age=60 * 60 * 24 * 7,
    )
    resp.delete_cookie(key=OAUTH_STATE_COOKIE)
    return resp
