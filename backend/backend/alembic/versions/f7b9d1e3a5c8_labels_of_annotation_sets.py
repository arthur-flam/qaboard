"""The labels a set of annotations declares, in order: the same choices, and keys, for everyone who annotates in it

Revision ID: f7b9d1e3a5c8
Revises: e6a8c0d2f4b7
Create Date: 2026-12-31 23:30:00.000000

"""
from alembic import op


# revision identifiers, used by Alembic.
revision = 'f7b9d1e3a5c8'
down_revision = 'e6a8c0d2f4b7'
branch_labels = None
depends_on = None


def upgrade():
  # a constant default: the table isn't rewritten. Servers that had no table of annotations got it with its column
  op.execute("ALTER TABLE annotation_sets ADD COLUMN IF NOT EXISTS labels text[] NOT NULL DEFAULT '{}'")


def downgrade():
  op.execute("ALTER TABLE annotation_sets DROP COLUMN IF EXISTS labels")
