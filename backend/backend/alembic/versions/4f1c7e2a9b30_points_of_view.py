"""What models answered about commits' results (backend/points_of_view.py, docs/design/point-of-view.md)

A new table: no lock on the others but for its foreign keys, on ci_commits and users, taken for an instant.

Revision ID: 4f1c7e2a9b30
Revises: 928ba1f0b313
Create Date: 2026-12-24 21:00:00.000000
"""
from alembic import op


# revision identifiers, used by Alembic.
revision = '4f1c7e2a9b30'
down_revision = '928ba1f0b313'
branch_labels = None
depends_on = None


def upgrade():
  op.execute("""
    CREATE TABLE IF NOT EXISTS points_of_view (
      id serial PRIMARY KEY,
      ci_commit_id integer NOT NULL REFERENCES ci_commits(id) ON DELETE CASCADE,
      kind text NOT NULL,
      key text NOT NULL UNIQUE,
      status text NOT NULL,
      model text NOT NULL,
      answer jsonb,
      steps jsonb,
      reads jsonb,
      problem text,
      input_tokens integer,
      output_tokens integer,
      seconds double precision,
      asked_by_id integer REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamp without time zone NOT NULL,
      updated_at timestamp without time zone NOT NULL
    )
  """)
  op.execute("CREATE INDEX IF NOT EXISTS ix_points_of_view_ci_commit_id ON points_of_view (ci_commit_id)")
  op.execute("CREATE INDEX IF NOT EXISTS ix_points_of_view_asked_by_id_created_at ON points_of_view (asked_by_id, created_at)")


def downgrade():
  op.execute("DROP TABLE IF EXISTS points_of_view")
