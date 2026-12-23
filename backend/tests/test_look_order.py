"""The order of `sort=look`: vectors that look alike together (backend/look_order.py), and how it's kept (backend/by_look.py)"""
import numpy as np
import pytest

from backend import look_order


def clusters(groups=6, size=40, dim=24, noise=0.15, seed=0):
  """(vectors, their group), shuffled"""
  rng = np.random.default_rng(seed)
  centers = rng.normal(size=(groups, dim))
  centers /= np.linalg.norm(centers, axis=1, keepdims=True)
  group = rng.permutation(np.repeat(np.arange(groups), size))
  vectors = centers[group] + noise * rng.normal(size=(len(group), dim)) / np.sqrt(dim)
  return (vectors / np.linalg.norm(vectors, axis=1, keepdims=True)).astype(np.float32), group


def runs_of(values):
  """How many times consecutive values differ, + 1"""
  return int((np.diff(values) != 0).sum()) + 1


class TestOrder:
  def test_what_looks_alike_is_together(self):
    vectors, group = clusters()
    order = look_order.order_of(vectors)
    assert sorted(order) == list(range(len(vectors)))
    assert runs_of(group) > 150
    # 6 at best: on a line, a group may stay in two parts
    assert runs_of(group[order]) <= 9

  def test_the_same_vectors_the_same_order(self):
    vectors, _ = clusters()
    assert np.array_equal(look_order.order_of(vectors), look_order.order_of(vectors.copy()))

  @pytest.mark.parametrize('n', [0, 1, 2, 3, 4, 17])
  def test_a_few(self, n):
    vectors, _ = clusters(size=3)
    assert sorted(look_order.order_of(vectors[:n])) == list(range(n))

  def test_equal_vectors(self):
    vectors = np.zeros((50, 8), dtype=np.float32)
    vectors[:, 0] = 1
    assert sorted(look_order.order_of(vectors)) == list(range(50))

  def test_the_repulsion_is_close_to_the_exact_one(self):
    points = np.random.default_rng(0).normal(size=300) * 20
    push, total = look_order.repulsion(points)
    apart = points[:, None] - points[None, :]
    near = 1 / (1 + apart ** 2)
    assert total == pytest.approx(near.sum() - len(points), rel=1e-2)
    exact = (apart * near ** 2).sum(axis=1)
    assert np.abs(push - exact).max() < 0.1 * np.abs(exact).max()

  def test_new_vectors_go_next_to_the_closest_and_nothing_else_moves(self):
    vectors, group = clusters()
    order = look_order.order_of(vectors[:200])
    longer = look_order.insert(order, vectors[:200], vectors[200:])
    assert sorted(longer) == list(range(240))
    assert [row for row in longer if row < 200] == list(order)
    assert runs_of(group[longer]) <= 12
    assert look_order.insert(order, vectors[:200], vectors[:0]) is order


class TestKept:
  @pytest.fixture
  def by_look(self, monkeypatch):
    """by_look with an index of 240 inputs (ids from 1000), without Redis, that counts what it computes"""
    from backend import by_look, embeddings
    vectors, _ = clusters()
    index = embeddings.Index('m')
    index.add([(1000 + i, embeddings.to_bytes(v), i) for i, v in enumerate(vectors)])
    monkeypatch.setattr(embeddings, 'index_of', lambda model: index)
    monkeypatch.setattr(by_look, 'redis_available', lambda: False)
    monkeypatch.setattr(by_look, '_local', {})
    computed = []
    order_of = look_order.order_of
    monkeypatch.setattr(look_order, 'order_of', lambda v: computed.append(len(v)) or order_of(v))
    by_look.computed = computed
    return by_look

  def test_computed_once_then_new_inputs_are_added(self, by_look):
    ids = list(range(1000, 1200))
    first = by_look.order('m', ['p'], ids)
    assert sorted(first) == ids and by_look.computed == [200]
    assert np.array_equal(by_look.order('m', ['p'], ids[::-1]), first) and by_look.computed == [200]
    more = by_look.order('m', ['p'], range(1000, 1220))
    assert len(more) == 220 and [i for i in more if i < 1200] == list(first) and by_look.computed == [200]
    # another project: another order
    by_look.order('m', ['q'], ids)
    assert by_look.computed == [200, 200]

  def test_too_many_new_ones_and_it_s_computed_again(self, by_look):
    by_look.order('m', ['p'], range(1000, 1100))
    by_look.order('m', ['p'], range(1000, 1200))
    assert by_look.computed == [100, 200]

  def test_inputs_without_an_embedding_and_those_gone_aren_t_in_it(self, by_look):
    assert sorted(by_look.order('m', ['p'], range(1100, 1300))) == list(range(1100, 1240))
    assert sorted(by_look.order('m', ['p'], range(1100, 1200))) == list(range(1100, 1200))
    assert by_look.computed == [140]

  def test_many_inputs_are_ordered_in_the_background(self, by_look, monkeypatch):
    monkeypatch.setattr(by_look, 'COMPUTED_AT_ONCE', 50)
    waiting = []
    monkeypatch.setattr(by_look.background, 'submit', lambda key, work: waiting.append(work))
    assert by_look.order('m', ['p'], range(1000, 1200)) is None
    waiting[0]()
    assert len(by_look.order('m', ['p'], range(1000, 1200))) == 200
    monkeypatch.setattr(by_look, 'MAX_INPUTS', 100)
    with pytest.raises(by_look.TooMany):
      by_look.order('m', ['q'], range(1000, 1200))
