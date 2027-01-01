"""The batches that ran on a collection (backend/inputs/collection_contents.py)

A collection's page lists them, and the list of collections says when each was last run on. Runs say their collection in
`data`: without an index, finding them reads every run of the server. Only the runs on collections are in it.

Revision ID: e6a8c0d2f4b7
Revises: d5f7b9c1e3a6
Create Date: 2026-12-31 23:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = 'e6a8c0d2f4b7'
down_revision = 'd5f7b9c1e3a6'
branch_labels = None
depends_on = None

INDEX = 'ix_outputs_collection_batch'


def upgrade():
  # outputs is big: CONCURRENTLY doesn't block writes while the index builds, but can't run in a transaction. A failed
  # build leaves an INVALID index that IF NOT EXISTS would keep: we drop it and build it again.
  with op.get_context().autocommit_block():
    is_invalid = op.get_bind().execute(sa.text(
      "SELECT 1 FROM pg_index JOIN pg_class ON pg_class.oid = pg_index.indexrelid WHERE pg_class.relname = :name AND NOT pg_index.indisvalid"
    ), {"name": INDEX}).first()
    if is_invalid:
      op.drop_index(INDEX, table_name='outputs', postgresql_concurrently=True, if_exists=True)
    op.create_index(INDEX, 'outputs', [sa.text("(data->>'collection_id')"), 'batch_id'],
                    postgresql_where=sa.text("(data->>'collection_id') IS NOT NULL"), postgresql_concurrently=True, if_not_exists=True)


def downgrade():
  with op.get_context().autocommit_block():
    op.drop_index(INDEX, table_name='outputs', postgresql_concurrently=True, if_exists=True)
