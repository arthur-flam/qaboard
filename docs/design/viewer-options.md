# Viewer options, and naming a second file

**Status**: implemented for images, videos, plots, point clouds and volumes. User docs: `website/docs/visualizations.mdx` (`#compare-with`, `#name-a-file`).
Code: `webapp/src/viewers/namedFiles.js` (what a name means), `webapp/src/viewers/images/askedView.js` (who asks for what),
`useCompared` in `webapp/src/viewers/images/compareWith.js`. Tests on both sides: `tests/fixtures/file-references.json`.

## The problem
A codec, a denoiser or a segmentation has a right answer: an original, a ground truth, a label. The image viewer could
compare with it, but only when people picked it in the **vs** menu, or when each batch said so (`view.images`). A project
couldn't say it once. And a second file could only be `input` or a file of the run: the usual ground truth, next to the
input in the dataset, had to be copied into every run's results.

## The decision
**Options are flat, on the visualization**, with the names and values `view.images` has already:

    outputs:
      visualizations:
        - name: Decoded
          path: decoded.png
          target: "{input.dir}/gt/{input.stem}.png"   # or compare:
          mode: difference
          diff: {method: deltaE, max: 3}
          analysis: profiles

Who wins, option by option: the visualization, then the run's `view.images` (its input's metadata, then its
configurations), then what people pick on the page. "Each test's own view", when off, goes back to the visualization's.
What a run compares with is one option: its `compare` replaces the visualization's `target`. In one place, `target` wins.

**One way to name a file**, one resolver (`resolve_file`) for every option that takes a second file, `path_groundtruth` and
`path_labels` too. Those named files of the run only: they mean the same.

| Written | Is |
|---|---|
| `input` | the run's input |
| `gt/{name}`, `{dir}/{stem}_gt.png` | a file of the run, from the file shown |
| `{frame}/truth.jpg` | the same, from the named parts of the visualization's `path` |
| `{input.dir}/gt/{input.stem}.png` | next to the input: `{input.dir}` is its full folder, database included |
| `s3://bucket/folder/x.png` | in a bucket connected for the project's inputs |
| `/data/gt/x.png` | in a folder the server reads |
| `reference` | the reference: how a test undoes the visualization's `target` |

- **A name is kept as it's written** where it applies to several runs (picks, the menu): each run opens its own file.
- **The viewer says what it looked for**, and why it isn't there. Then it compares with the reference.

**What people pick is in the page's link**, in `controls.compared`, by the path of the file shown: `all` (the file for every
run, as it's named), `runs` (for one run, by its id), and the same for its role, `as` and `as_runs`. It follows the controls
like the mode does: it stays from one commit to the next, and **Reset** drops it.

**Videos** take `compare` and `mode`, from the visualization only: a run's `view.images` is about its images, and its files
aren't videos. They have no `target`: the viewer compares two videos.

## Who may read the file
Naming a file gives no right to read it. The web app writes a URL, and the server decides, like for any other file:
- `/s/<path>` and `/iiif/`, checked by `backend/backend/api/files.py` as the person who looks: a project's `qaboard.yaml` that
  names another project's file shows it to the people who can open that project, and an error to the others.
- `s3://` is the virtual path of the inputs in buckets ([bucket-inputs.md](bucket-inputs.md)): only what a bucket connected
  for a project the person reads reaches, with that bucket's credentials.
- **`..` is resolved in the browser**, before the URL is written. The image server's identifiers can't have any (its web
  server and ours could read them differently: `image_server_path` refuses them), so the path checked is the path read.
  A relative name can't leave the run's folder, an `s3://` name its bucket. An absolute one can go anywhere: it's the
  same as writing the path it ends at.

There is no endpoint for this, so no second place with access rules to keep right.

## Rejected
- **Options nested under `images:` or `viewer:`**. `view.images` nests them because a run's view has other keys (`show`).
  A visualization is one viewer already, and its other options (`side_by_side`, `fps`, `path_groundtruth`) are flat.
- **A `view:` block in a visualization**, the same as in a batch. `view.show` means nothing there, and people would
  wonder which of the two `view` wins.
- **Prefixes, like `input:gt/{stem}.png`** for a file next to the input. It reads like a URL, needs its own rules for what
  it's relative to, and can't say `{input.dir}/../labels`. `{input.dir}` is a path like the others.
- **`metadata.truth`**, a file named by the input's metadata. The metadata can have `view: {images: {target: ...}}`
  already, with a full path or `s3://`.
- **Files of the project's repository**. The server doesn't read them. A run can save the file it needs.
- **Checking the file in `qa`**: it's what the server reads that matters, not the machine that runs.

## Limits
- The viewer opens on the difference when a target is asked for, before it knows that the file is there.
- The server is asked for the first byte of a file outside of the run (`fileIsThereQuery`): one small request per card.
