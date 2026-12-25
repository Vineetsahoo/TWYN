"""User accounts: deactivation, ending sessions, and single sign-on identities.

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-25
"""

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("users") as b:
        b.add_column(sa.Column("active", sa.Boolean, nullable=False, server_default=sa.true()))
        b.add_column(sa.Column("sso_subject", sa.String(512), nullable=True))
        b.add_column(
            sa.Column("sessions_valid_after", sa.Float, nullable=False, server_default="0")
        )
        b.create_unique_constraint("uq_users_sso_subject", ["sso_subject"])


def downgrade() -> None:
    with op.batch_alter_table("users") as b:
        b.drop_constraint("uq_users_sso_subject", type_="unique")
        b.drop_column("sessions_valid_after")
        b.drop_column("sso_subject")
        b.drop_column("active")
