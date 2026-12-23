"""Initial schema: entities as JSON documents, append-only audit log, locks and sessions.

Revision ID: 0001
Revises:
Create Date: 2026-12-23
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

from app.db.migrations import triggers

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

Doc = sa.JSON().with_variant(JSONB(), "postgresql")
Seq = sa.BigInteger().with_variant(sa.Integer, "sqlite")


def upgrade() -> None:
    op.create_table(
        "incidents",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("created_at", sa.String(40), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("severity", sa.String(4), nullable=False),
        sa.Column("service", sa.String(128), nullable=False),
        sa.Column("cluster", sa.String(128), nullable=False),
        sa.Column("doc", Doc, nullable=False),
    )
    op.create_index("ix_incidents_created_at", "incidents", ["created_at"])
    op.create_index("ix_incidents_status", "incidents", ["status"])
    op.create_index("ix_incidents_cluster", "incidents", ["cluster"])

    op.create_table(
        "proposals",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("incident_id", sa.String(64), nullable=False),
        sa.Column("created_at", sa.String(40), nullable=False),
        sa.Column("doc", Doc, nullable=False),
    )
    op.create_index("ix_proposals_incident_id", "proposals", ["incident_id"])

    op.create_table(
        "dry_runs",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("proposal_id", sa.String(64), nullable=False),
        sa.Column("started_at", sa.String(40), nullable=False),
        sa.Column("doc", Doc, nullable=False),
    )
    op.create_index("ix_dry_runs_proposal_id", "dry_runs", ["proposal_id"])

    op.create_table(
        "decisions",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("proposal_id", sa.String(64), nullable=False),
        sa.Column("verdict", sa.String(32), nullable=False),
        sa.Column("decided_at", sa.String(40), nullable=False),
        sa.Column("doc", Doc, nullable=False),
    )
    op.create_index("ix_decisions_proposal_id", "decisions", ["proposal_id"])
    op.create_index("ix_decisions_verdict", "decisions", ["verdict"])
    op.create_index("ix_decisions_decided_at", "decisions", ["decided_at"])

    op.create_table(
        "promotions",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("decision_id", sa.String(64), nullable=False),
        sa.Column("applied_at", sa.String(40), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("doc", Doc, nullable=False),
    )
    op.create_index("ix_promotions_decision_id", "promotions", ["decision_id"])

    op.create_table(
        "audit_entries",
        sa.Column("seq", Seq, primary_key=True, autoincrement=True),
        sa.Column("id", sa.String(64), nullable=False, unique=True),
        sa.Column("entity_type", sa.String(32), nullable=False),
        sa.Column("entity_id", sa.String(128), nullable=False),
        sa.Column("timestamp", sa.String(40), nullable=False),
        sa.Column("doc", Doc, nullable=False),
    )
    op.create_index("ix_audit_entries_entity_type", "audit_entries", ["entity_type"])
    op.create_index("ix_audit_entries_timestamp", "audit_entries", ["timestamp"])

    op.create_table(
        "tfs_snapshots",
        sa.Column("seq", Seq, primary_key=True, autoincrement=True),
        sa.Column("timestamp", sa.String(40), nullable=False),
        sa.Column("doc", Doc, nullable=False),
    )

    op.create_table(
        "users",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("username", sa.String(128), nullable=False, unique=True),
        sa.Column("password_hash", sa.String(256), nullable=True),
        sa.Column("doc", Doc, nullable=False),
    )

    op.create_table(
        "policy_versions",
        sa.Column("version", sa.Integer, primary_key=True, autoincrement=False),
        sa.Column("changed_at", sa.String(40), nullable=False),
        sa.Column("doc", Doc, nullable=False),
    )

    op.create_table(
        "revoked_tokens",
        sa.Column("jti", sa.String(64), primary_key=True),
        sa.Column("expires_at", sa.Float, nullable=False),
    )
    op.create_index("ix_revoked_tokens_expires_at", "revoked_tokens", ["expires_at"])

    op.create_table(
        "deployment_locks",
        sa.Column("key", sa.String(256), primary_key=True),
        sa.Column("owner", sa.String(128), nullable=False),
        sa.Column("expires_at", sa.Float, nullable=False),
    )

    op.create_table(
        "sla_pages",
        sa.Column("decision_id", sa.String(64), primary_key=True),
        sa.Column("paged_at", sa.String(40), nullable=False),
    )

    if op.get_bind().dialect.name == "postgresql":
        op.execute(triggers.POSTGRES_FUNCTION)
        op.execute(triggers.POSTGRES_TRIGGER)
    else:
        op.execute(triggers.SQLITE_NO_UPDATE)
        op.execute(triggers.SQLITE_NO_DELETE)


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP TRIGGER IF EXISTS audit_entries_append_only ON audit_entries")
        op.execute("DROP FUNCTION IF EXISTS twyn_audit_append_only()")
    for t in (
        "sla_pages",
        "deployment_locks",
        "revoked_tokens",
        "policy_versions",
        "users",
        "tfs_snapshots",
        "audit_entries",
        "promotions",
        "decisions",
        "dry_runs",
        "proposals",
        "incidents",
    ):
        op.drop_table(t)
