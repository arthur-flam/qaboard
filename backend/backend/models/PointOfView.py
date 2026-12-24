"""
What a model answered about a commit's results (backend/points_of_view.py). The migration 4f1c7e2a9b30 creates the table
on existing databases: keep both the same, since new databases get the tables from these models.
"""
from sqlalchemy import Column, DateTime, Float, ForeignKey, Index, Integer, Text
from sqlalchemy.dialects.postgresql import JSONB

from backend import clock
from backend.models import Base


class PointOfView(Base):
  __tablename__ = 'points_of_view'

  id = Column(Integer, primary_key=True)
  ci_commit_id = Column(Integer, ForeignKey('ci_commits.id', ondelete='CASCADE'), nullable=False)
  # glance (the sentence), closer (the deeper analysis)
  kind = Column(Text, nullable=False)
  # what it was made from: a hash of the evidence, the prompt's version and the model
  key = Column(Text, nullable=False, unique=True)
  # running, done, refused (the answer didn't pass the checks), failed (no answer)
  status = Column(Text, nullable=False)
  model = Column(Text, nullable=False)
  # {tone, text, start} or {summary, findings, left_out}: run ids and texts, checked
  answer = Column(JSONB, nullable=True)
  # closer: what it did so far, for people who wait
  steps = Column(JSONB, nullable=True)
  # closer: the files it read: only who can read them all gets its answer
  reads = Column(JSONB, nullable=True)
  # why it was refused or failed, for admins and the evaluation
  problem = Column(Text, nullable=True)
  input_tokens = Column(Integer, nullable=True)
  output_tokens = Column(Integer, nullable=True)
  seconds = Column(Float, nullable=True)
  asked_by_id = Column(Integer, ForeignKey('users.id', ondelete='SET NULL'), nullable=True)
  created_at = Column(DateTime, nullable=False, default=clock.utcnow)
  updated_at = Column(DateTime, nullable=False, default=clock.utcnow)

  __table_args__ = (
    Index('ix_points_of_view_ci_commit_id', 'ci_commit_id'),
    Index('ix_points_of_view_asked_by_id_created_at', 'asked_by_id', 'created_at'),
  )
