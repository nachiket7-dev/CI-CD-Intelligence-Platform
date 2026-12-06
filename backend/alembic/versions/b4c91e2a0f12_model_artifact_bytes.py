"""model_artifact_bytes

Revision ID: b4c91e2a0f12
Revises: ae273517a068
Create Date: 2026-12-05 12:30:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b4c91e2a0f12"
down_revision: str | Sequence[str] | None = "ae273517a068"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add DB-backed model artifact columns and expanded pre-run telemetry columns."""
    with op.batch_alter_table("models", schema=None) as batch_op:
        batch_op.add_column(sa.Column("artifact_bytes", sa.LargeBinary(), nullable=True))
        batch_op.add_column(sa.Column("artifact_sha256", sa.String(length=64), nullable=True))

    with op.batch_alter_table("runs", schema=None) as batch_op:
        batch_op.add_column(sa.Column("workflow_id", sa.String(length=64), nullable=True))
        batch_op.add_column(sa.Column("is_default_branch", sa.Integer(), server_default="0", nullable=False))
        batch_op.add_column(sa.Column("touches_tests", sa.Integer(), server_default="0", nullable=False))
        batch_op.add_column(sa.Column("docs_only", sa.Integer(), server_default="0", nullable=False))


def downgrade() -> None:
    """Revert DB-backed model artifact columns and expanded pre-run telemetry columns."""
    with op.batch_alter_table("runs", schema=None) as batch_op:
        batch_op.drop_column("docs_only")
        batch_op.drop_column("touches_tests")
        batch_op.drop_column("is_default_branch")
        batch_op.drop_column("workflow_id")

    with op.batch_alter_table("models", schema=None) as batch_op:
        batch_op.drop_column("artifact_sha256")
        batch_op.drop_column("artifact_bytes")
