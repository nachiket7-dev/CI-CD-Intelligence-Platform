"""Model artifacts on local disk and serialized bytes for database persistence."""

from __future__ import annotations

import hashlib
import io
from pathlib import Path
from typing import Any

import joblib


def save_bundle(models_dir: Path, version: str, bundle: dict[str, Any]) -> Path:
    models_dir.mkdir(parents=True, exist_ok=True)
    path = models_dir / f"{version}.joblib"
    joblib.dump(bundle, path, compress=3)
    return path


def load_bundle(path: Path | str) -> dict[str, Any]:
    return joblib.load(path)


def dump_bundle_bytes(bundle: dict[str, Any]) -> tuple[bytes, str]:
    buf = io.BytesIO()
    joblib.dump(bundle, buf, compress=3)
    raw = buf.getvalue()
    sha256 = hashlib.sha256(raw).hexdigest()
    return raw, sha256


def load_bundle_bytes(raw: bytes) -> dict[str, Any]:
    return joblib.load(io.BytesIO(raw))
