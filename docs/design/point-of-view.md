# The commit page's point of view

Status: proof of concept (December 2026), on a branch. Without a model it works and is measured. With one, it is built and tested
against a scripted gateway: no real model was measured.

The page says "Regressed 8, largest: Overshoot +7.14 pts". It should say what to think of it, and where to look first.

## What it does
1. **A verdict, short: a sentence or two and the one run to open first**, at the top of the page. By rules
   (`qaboard/point_of_view/rules.py`), always. Never a list of runs: the page has them, in order, with ways to go through them.
2. **Details**, folded: up to 4 lines the sentence doesn't say already, text only. By rules too.
3. **The sentence by a model**, when an admin sets a gateway: one call, once per results, checked in code. Refused or failed: the
   rules' sentence stays.
4. **Look closer**, on click: a model calls `qa mcp`'s evidence functions as read-only tools, images included, and reports findings
   that each name a run.

## Decisions
- **The facts do the work** (`facts.py`). What averages hide is found by code, not by a model: runs that get worse
  together (a folder, a configuration, a word of their names), a metric whose median is fine and that gets much worse on
  some runs, runs that are gone. The model gets these facts, not a table to analyze: small models are bad at arithmetic.
- **A stored answer is keyed by a hash of the facts, computed from what the viewer can read** (`backend/backend/caller_api.py`
  calls our own API with their credentials). So there is no access rule to keep in step: who reads other results computes
  another key. A deeper analysis also lists the files it read, checked again for each viewer.
- **The page asks for the sentence** (a POST, once shown), rather than the server when a batch ends: results nobody opens cost
  nothing. It isn't asked when a batch is running, nor when no run got worse.
- **The check** (`check.py`) wants each number in the evidence, on a line about the metric it's given for; names and runs that
  exist; no "improved" where nothing did; no "fine" over a crash; no verdict on shipping. It can't check an explanation
  ("draws halos") or what was seen in an image: the page says so.
- **Commit messages** are fenced, and their numbers don't count as evidence. Tools only read this comparison's runs.

## Evaluation
`scripts/point_of_view/evaluate.py` on the cases of `scripts/point_of_view/cases/`: recorded from real runs of the stories in `examples/`
(`record_stories.py`, `record_cases.py`), or constructed where they can't run or are quicker to write (`construct_cases.py`: the
detector, a message with orders, a running batch, runs removed, nothing moved). The right answers are in `expected.yaml`.
The rules were written while looking at the first set, so their score there (17 of 17) says little. On 5 cases they had never
seen, they named what matters in 3, and said nothing false in any. They missed that a metric went both ways (fixed since), and
don't say which 2 of 4 worse sequences matter. In one of the two, they found a regression the story's author never mentions.
Too few cases to choose a model by: add real commits, with what people said of them.

Models: not measured, there is no gateway to try them on. The model's part is off, and can be left out. A prompt is about 900 tokens (1,200 at most in these cases), estimated from its characters.

## Known limits
- No noise floor (`docs/quality-ledger-plan.md`): times under 10% are ignored, times that move on few runs are called noise.
- The text appears after the page and pushes it down; the model's sentence then replaces the rules'.
- The work runs in threads of the backend's processes: a deploy loses it, and it's asked again after a few minutes. For
  real use, a job of its own.
- Images are opened with Pillow in the backend, not by the image server: raw and very large ones aren't.
- Its calls to our own API count in the viewer's request limit and in the request metrics.
- What the page's filter hides is in the text (it says so). Results of two projects aren't compared.
