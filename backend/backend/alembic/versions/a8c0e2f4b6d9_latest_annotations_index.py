"""An index of the annotations of a set, the latest first

The Annotations page starts with the latest ones: without it, each page reads every annotation of the sets (seconds for a million).
`input_id` is in the index too: counting those a project sees doesn't read the table.
Also declared in the models, for databases created by the app.

Revision ID: a8c0e2f4b6d9
Revises: f7b9d1e3a5c8
Create Date: 2027-01-01 00:30:00.000000

"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = 'a8c0e2f4b6d9'
down_revision = 'f7b9d1e3a5c8'
branch_labels = None
depends_on = None


index_name = 'ix_annotations_live_set_id_created_at'


def upgrade():
  # CONCURRENTLY doesn't block writes while the index builds, but can't run in a transaction.
  # If it fails, it leaves an INVALID index that IF NOT EXISTS would keep: we drop it and build it again.
  with op.get_context().autocommit_block():
    is_invalid = op.get_bind().execute(sa.text(
      "SELECT 1 FROM pg_index JOIN pg_class ON pg_class.oid = pg_index.indexrelid WHERE pg_class.relname = :name AND NOT pg_index.indisvalid"
    ), {"name": index_name}).first()
    if is_invalid:
      op.drop_index(index_name, table_name='annotations', postgresql_concurrently=True, if_exists=True)
    op.create_index(
      index_name, 'annotations', ['set_id', sa.text('created_at DESC'), sa.text('id DESC')],
      postgresql_include=['input_id'],
      postgresql_where=sa.text('deleted_at IS NULL'),
      postgresql_concurrently=True, if_not_exists=True,
    )


def downgrade():
  with op.get_context().autocommit_block():
    op.drop_index(index_name, table_name='annotations', postgresql_concurrently=True, if_exists=True)
