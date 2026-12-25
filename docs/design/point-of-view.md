# The commit page's glance

The page said "Regressed 8, largest: Overshoot +7.14 pts". It now also says what changed, in a sentence or two, and which run to
open first: "Edge overshoot (halos) got worse on both runs that measure it (up to +6.8 pts, past its target ≤ 5%). In
exchange, MTF50 (+52%) and Noise (-53%) improved."

## Decisions
- **Rules, no model** (`qaboard/point_of_view/`). `facts.py` finds what averages hide: runs that get worse together (a folder, a
  configuration, a word of their names), a metric whose median is fine and that gets much worse on some runs, runs that are gone,
  fewer tests. `rules.py` writes. Nothing is stored or sent. A version with an LLM was tried up to a scripted gateway, never
  with a real model, and removed: it is in the history of the branch `claude/point-of-view-poc`, commit 48c92cb.
- **It describes, it doesn't judge**: no advice on what deserves people's time, no verdict on shipping (the gate's).
- **Short**: at most a few sentences, one run, 4 folded lines. The page has the runs, in order, and ways to go through them.
- **One box with the failed runs** when some failed: how many are new, then the rest. Else a box of its own.
- **Key metrics and tolerances are the project's** (`docs/rfcs/metrics.md`): `qaboard/key_metrics.py` says what matters, for the
  batch's own metrics file; `qaboard/tolerance.py` which changes are small. Without a tolerance: under 0.2%, 10% for times.
- **Silent when it can't say**: no key metrics (the owners', the code's or the metrics file's) or no values of them, runs that aren't finished, no reference, a filter (it's about all the runs), or
  results of two projects.
- **Access**: the server reads the facts through its own API with the viewer's credentials (`backend/backend/caller_api.py`).

## Evaluation
`uv run scripts/point_of_view/evaluate.py`, on `scripts/point_of_view/cases/`: recorded from real runs of the stories in `examples/`
(`record_stories.py`, `record_cases.py`), or constructed (`construct_cases.py`). The right answers are in `expected.yaml`. The rules were
written while looking at most of them, so the score says little. On 5 cases they had never seen, they first named what matters
in 3, and said nothing false. Real commits, with what people said of them, are what's missing.

## Known limits
- Without a tolerance, times that move on few runs are called unclear: QA-Board doesn't measure noise.
- It appears just after the page, and pushes it down.
- Its calls to our own API count in the viewer's request limit and in the request metrics.
