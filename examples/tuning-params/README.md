# Describe your parameters: a QA-Board example

A toy image pipeline whose entrypoint has a `params(context)` function: it describes the pipeline's parameters, so that
QA-Board's **Run tests / tuning** form suggests them and checks their values
([docs](https://samsung.github.io/qaboard/docs/tuning-from-the-webapp#describe-your-parameters)). It isn't part of the
demo world: its metrics are made up from the parameters, in a few lines of `qa/main.py`.

```bash
pip install qaboard
cd examples/tuning-params

qa batch night_tests --list-params    # what the form reads: the parameters of each configuration, as JSON. Nothing runs
qa --tuning '{"denoise.__Version__": "1.2.0"}' batch night_tests --list-params    # with another version of a block
qa batch night_tests             # runs the pipeline on 6 scenes, with 2 configurations
qa --label tune optimize --batch night_tests --config-file qa/tune.yaml    # searches better parameters. Needs a QA-Board server
```

- `blocks/*.yaml` declare each block's parameters: type, range, default, and its versions. `configs/*.yaml` set values.
- `params()` answers from those files. Your project can read its own headers, schemas or registers instead.
- `qa/tune.yaml` names the parameters to tune, and `params()` says the rest. `tone.table` is a whole curve
  ([docs](https://samsung.github.io/qaboard/docs/auto-optimization#curves)).
- `denoise.chroma_sigma` only exists in the night configuration: the form says so. The day tests also run with each value you try, and ignore it.
