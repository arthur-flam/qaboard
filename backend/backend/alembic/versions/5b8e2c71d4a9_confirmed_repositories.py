"""Repository links say who confirmed them (project_repos.confirmed_at, confirmed_by_id; backend/repositories.py)

The server reads, with its own credentials, the repository a project is named after. Another one only if someone who may
speak for it confirmed the link. Links from before are not confirmed: nothing says who made them.
Also declared in the models, for databases created by the app. Older versions ignore the columns.

Revision ID: 5b8e2c71d4a9
Revises: e9b1d3f5a7c9
Create Date: 2026-12-22 10:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = '5b8e2c71d4a9'
down_revision = 'e9b1d3f5a7c9'
branch_labels = None
depends_on = None


def has_column(table, column):
  return any(c['name'] == column for c in sa.inspect(op.get_bind()).get_columns(table))


def upgrade():
  # a small table: we give up rather than wait behind long queries
  op.execute("SET LOCAL lock_timeout = '5s'")
  if not has_column('project_repos', 'confirmed_at'):
    op.add_column('project_repos', sa.Column('confirmed_at', sa.DateTime(), nullable=True))
  if not has_column('project_repos', 'confirmed_by_id'):
    op.add_column('project_repos', sa.Column('confirmed_by_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True))


def downgrade():
  op.drop_column('project_repos', 'confirmed_by_id')
  op.drop_column('project_repos', 'confirmed_at')
