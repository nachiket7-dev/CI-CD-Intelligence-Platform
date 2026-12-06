"""github_oauth_workspaces

Revision ID: c8e4b71a2d90
Revises: b4c91e2a0f12
Create Date: 2026-12-05 18:00:00.000000

"""

from collections.abc import Sequence
from datetime import datetime

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c8e4b71a2d90"
down_revision: str | Sequence[str] | None = "b4c91e2a0f12"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create workspaces table, seed public workspace, and scope tenant tables."""
    op.create_table(
        "workspaces",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("slug", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("github_user_id", sa.Integer(), nullable=True),
        sa.Column("github_login", sa.String(length=80), nullable=True),
        sa.Column("avatar_url", sa.String(length=500), nullable=True),
        sa.Column("webhook_secret", sa.String(length=128), server_default="", nullable=False),
        sa.Column("model_mode", sa.String(length=16), server_default="shared", nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("github_user_id"),
    )
    with op.batch_alter_table("workspaces", schema=None) as batch_op:
        batch_op.create_index(batch_op.f("ix_workspaces_github_login"), ["github_login"], unique=False)
        batch_op.create_index(batch_op.f("ix_workspaces_slug"), ["slug"], unique=True)

    workspaces_tbl = sa.table(
        "workspaces",
        sa.column("id", sa.Integer),
        sa.column("slug", sa.String),
        sa.column("name", sa.String),
        sa.column("webhook_secret", sa.String),
        sa.column("model_mode", sa.String),
        sa.column("created_at", sa.DateTime),
    )
    op.bulk_insert(
        workspaces_tbl,
        [
            {
                "id": 1,
                "slug": "public",
                "name": "Public Showcase",
                "webhook_secret": "",
                "model_mode": "shared",
                "created_at": datetime(2026, 1, 1, 0, 0, 0),
            }
        ],
    )
    if op.get_bind().dialect.name == "postgresql":
        op.execute(
            sa.text(
                "SELECT setval(pg_get_serial_sequence('workspaces', 'id'), "
                "COALESCE((SELECT MAX(id) FROM workspaces), 1))"
            )
        )

    with op.batch_alter_table("repositories", schema=None) as batch_op:
        batch_op.add_column(sa.Column("workspace_id", sa.Integer(), server_default="1", nullable=False))
        batch_op.drop_index(batch_op.f("ix_repositories_full_name"))
        batch_op.create_index(batch_op.f("ix_repositories_full_name"), ["full_name"], unique=False)
        batch_op.create_index(batch_op.f("ix_repositories_workspace_id"), ["workspace_id"], unique=False)
        batch_op.create_unique_constraint(
            "uq_repositories_workspace_full_name", ["workspace_id", "full_name"]
        )
        batch_op.create_foreign_key("fk_repositories_workspace_id", "workspaces", ["workspace_id"], ["id"])

    with op.batch_alter_table("runs", schema=None) as batch_op:
        batch_op.add_column(sa.Column("workspace_id", sa.Integer(), server_default="1", nullable=False))
        batch_op.drop_constraint("uq_runs_external_identity", type_="unique")
        batch_op.drop_index("ix_runs_source_repo_started")
        batch_op.create_index(batch_op.f("ix_runs_workspace_id"), ["workspace_id"], unique=False)
        batch_op.create_index(
            "ix_runs_ws_source_repo_started", ["workspace_id", "source", "repo", "started_at"], unique=False
        )
        batch_op.create_unique_constraint(
            "uq_runs_ws_external_identity", ["workspace_id", "source", "external_run_id", "run_attempt"]
        )
        batch_op.create_foreign_key("fk_runs_workspace_id", "workspaces", ["workspace_id"], ["id"])

    with op.batch_alter_table("models", schema=None) as batch_op:
        batch_op.add_column(sa.Column("workspace_id", sa.Integer(), server_default="1", nullable=False))
        batch_op.create_index(batch_op.f("ix_models_workspace_id"), ["workspace_id"], unique=False)
        batch_op.create_foreign_key("fk_models_workspace_id", "workspaces", ["workspace_id"], ["id"])

    with op.batch_alter_table("background_jobs", schema=None) as batch_op:
        batch_op.add_column(sa.Column("workspace_id", sa.Integer(), server_default="1", nullable=True))
        batch_op.create_index(batch_op.f("ix_background_jobs_workspace_id"), ["workspace_id"], unique=False)
        batch_op.create_foreign_key("fk_background_jobs_workspace_id", "workspaces", ["workspace_id"], ["id"])


def downgrade() -> None:
    """Revert workspace scoping and drop workspaces table."""
    with op.batch_alter_table("background_jobs", schema=None) as batch_op:
        batch_op.drop_constraint("fk_background_jobs_workspace_id", type_="foreignkey")
        batch_op.drop_index(batch_op.f("ix_background_jobs_workspace_id"))
        batch_op.drop_column("workspace_id")

    with op.batch_alter_table("models", schema=None) as batch_op:
        batch_op.drop_constraint("fk_models_workspace_id", type_="foreignkey")
        batch_op.drop_index(batch_op.f("ix_models_workspace_id"))
        batch_op.drop_column("workspace_id")

    with op.batch_alter_table("runs", schema=None) as batch_op:
        batch_op.drop_constraint("fk_runs_workspace_id", type_="foreignkey")
        batch_op.drop_constraint("uq_runs_ws_external_identity", type_="unique")
        batch_op.drop_index("ix_runs_ws_source_repo_started")
        batch_op.drop_index(batch_op.f("ix_runs_workspace_id"))
        batch_op.create_index("ix_runs_source_repo_started", ["source", "repo", "started_at"], unique=False)
        batch_op.create_unique_constraint(
            "uq_runs_external_identity", ["source", "external_run_id", "run_attempt"]
        )
        batch_op.drop_column("workspace_id")

    with op.batch_alter_table("repositories", schema=None) as batch_op:
        batch_op.drop_constraint("fk_repositories_workspace_id", type_="foreignkey")
        batch_op.drop_constraint("uq_repositories_workspace_full_name", type_="unique")
        batch_op.drop_index(batch_op.f("ix_repositories_workspace_id"))
        batch_op.drop_index(batch_op.f("ix_repositories_full_name"))
        batch_op.create_index(batch_op.f("ix_repositories_full_name"), ["full_name"], unique=True)
        batch_op.drop_column("workspace_id")

    with op.batch_alter_table("workspaces", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_workspaces_slug"))
        batch_op.drop_index(batch_op.f("ix_workspaces_github_login"))

    op.drop_table("workspaces")
