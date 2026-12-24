"""
A point of view on a commit's results: what to think of them, in a sentence or two, and where to look first.
A proof of concept. Design, evaluation and what's left: docs/design/point-of-view.md.

- `facts.py`: what the sentences are made from, compact, computed from the evidence `qa mcp` answers with
  (qaboard/evidence.py). It looks for what averages hide: tests that get worse together, a metric that pays for
  another, tests that are gone.
- `rules.py`: the sentence without a model. It shows when no model is configured, when a call fails, and when a model's
  answer is refused. It is also what models must beat.
- `glance.py`: the sentence by a small model, one call, without tools.
- `check.py`: what a model's answer must pass: its numbers and runs are in the evidence, it doesn't call fine what the
  rules found broken, it gives no verdict (the quality gate does).
- `closer.py`: the deeper analysis, a model that calls the evidence functions as read-only tools.
- `gateway.py`: the OpenAI-compatible chat completions client.

Nothing here knows the server or a database: the backend (backend/backend/points_of_view.py) decides who asks, stores
answers and runs them in the background; scripts/point_of_view/evaluate.py measures them on recorded cases.

Text from runs and commits (messages, logs, inputs' names) is anyone's: it goes to models fenced, as data. What a model
answers is as untrusted as what it read: it is checked, and shown as text.
"""
