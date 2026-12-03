"""Background job inspection endpoints."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from ..db import get_session
from ..schemas import BackgroundJobOut
from ..services_jobs import get_job, list_jobs
from .serializers import job_out

router = APIRouter(prefix="/jobs", tags=["jobs"])
DB = Annotated[Session, Depends(get_session)]


@router.get("", response_model=list[BackgroundJobOut])
def read_jobs(db: DB, limit: Annotated[int, Query(ge=1, le=100)] = 25) -> list[BackgroundJobOut]:
    return [job_out(j) for j in list_jobs(db, limit=limit)]


@router.get("/{job_id}", response_model=BackgroundJobOut)
def read_job(job_id: int, db: DB) -> BackgroundJobOut:
    return job_out(get_job(db, job_id))
