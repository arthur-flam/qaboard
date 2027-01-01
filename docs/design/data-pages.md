# Data pages: see what's annotated, annotate anything, know what's in a collection

Status: built in December 2026. Builds on `annotations.md` (sets, permissions, history), `annotations-editor.md` (the editor), `inputs-and-collections.md`.
This page is the contract between the server, `qa` and the web app for what it added, and why.

## The people, and what they come to do
| Who | Comes with | Leaves with |
|---|---|---|
| **Dana**, looks at results | "The night shots look wrong" | Regions marked, with the reason, on 20 photos, and a link for the team |
| **Yoav**, trains a detector | Labels from a tool, some wrong | The rare labels found, looked at one next to the other, fixed |
| **Noa**, owns the test sets | "What do we test on? Is night covered?" | A collection whose content she can defend, and what changed since the last release |
| **Lena**, evaluates an LLM | Transcripts, logs, JSON answers | The lines that are wrong, labeled; each answer rated |
| **A newcomer** | A link someone sent | Knows what the page shows, and the next thing to do |

What was wrong: the Annotations page listed sets by name, as a table to administer them, and never showed one annotated thing. Files that aren't images, sounds
or videos had no annotations at all. Collections were names in a list, and a collection's page showed tiles but not what they amount to.

## Rules of these pages
- **Show the data, not its container.** The first thing on each page is pictures (or text, or a time) of what's in it.
- **Every number is a link or a filter.** A count that can't be clicked is a dead end.
- **One next step, always visible**: from annotations, to the next input to annotate, a collection, or a batch. From a collection, to run on it.
- **Filters are in the address**: any view can be sent.
- Managing (who sees, renaming, archiving) stays one click away, not in the way.
- **A click opens, everywhere.** Selecting is rarer: a tile's checkbox does it, also while something is selected or a collection is edited (`useTileGrid.js`).
- **People draw in the set they look at, or are told.** On a page that one set filters (`annotation_set=`, `set=`), the viewer writes in this set, until people pick another (`useSets.js`). When only its owner edits it, the button
  names where it goes, "Annotate in alice/annotations", made with the first annotation. From any other link, the viewer says it: "Only Bob edits labels/objects: what you mark goes in...".
- **Two sets shown together never have the same color**, while there are enough of them: one that clashes has another on this page, and in the viewer over it (`pageSets.jsx`, `distinct_colors`). A set's own color doesn't change.
- **Lists load where people are** (`usePaged.js`): who drags the scrollbar to the end of 10,000 annotations asks for the last ones, not all those before.

## Kinds of annotations
A region's `type`. New ones come with a new type, never as a key that narrows another (`annotations.md`).

| What people say | `region` | On |
|---|---|---|
| Box | `{type: 'bbox', x, y, w, h}` | images, videos |
| Outline | `{type: 'polygon', points: [[x, y], ...], x, y, w, h}` | images |
| Point | `{type: 'point', x, y}` | images |
| Time | `{type: 'interval', start, end}`, maybe with a box | sounds, videos |
| Lines | `{type: 'lines', first_line, last_line, quote?}` | text files: logs, JSON, CSV, Markdown, code |
| The whole input | `null` | **anything**: a folder, a raw file, a PDF, a point cloud |

- **`polygon`**: 3 to 1,000 points, to 1/100th of a pixel, inside the image. `x, y, w, h` are the whole pixels around it (floor and ceil), **computed by the
  server** whatever clients send: code that crops a box, `image[y:y+h, x:x+w]`, also crops an outline. It isn't checked for self-crossing. Not a mask: no holes, no brush. `image_width`, `image_height` as for boxes.
- **`point`**: `x, y`, inside the image. No size: code that needs one chooses it.
- **`lines`**: from 1, both included, at most 1,000,000,000. `quote`: the start of these lines (1,000 characters at most) when they were marked, sent by the client: what lists show without reading the
  file, and what tells that the file changed since. Not part of which region it is: left out of comparisons and digests. No columns: a word is said in the description.
- **The whole input**: `region: null`, sent explicitly (`"region": null`; a request without `region` stays an error, that catches mistakes). It needs a label or a description.
  A set can have several on an input (two people's).
- An annotation's type doesn't change: null stays null.

### What runs get
- `find()` gives all the types of regions, and what's said of whole inputs with `whole_inputs=True`. **Requests say `whole_inputs: true` to get those about whole inputs**: `qa` versions that don't know them don't send it, and don't get them, so that someone tagging a
  photo doesn't stop their batches. The answer says how many were left out (`whole_inputs_left_out`), and `find()` prints it: `save()` deletes what isn't given.
  `save()` also protects them by itself: see *Saving what `find()` gave*.
- **In `run()`, `context.annotations` has regions only**, as before: code that loops over boxes doesn't break when someone rates the photo. Those about the whole input are in
  **`context.whole_input_annotations`**: the same objects, `region: None`. Both count in `annotations_used`' digest.
- **Saving what `find()` gave**: for each input, `save()` deletes those an earlier `save()` made that aren't given anymore, and items of `find()` don't have those about the whole input. So for an input whose items all come from
  `find()` without `whole_inputs=True`, the SDK sends `whole_input: false`: what's said of the whole of it stays (`whole_inputs_kept`), and `save()` says so. Lists that scripts make are complete, an empty one too: they delete as they always did.
- `one_run_per: annotation` makes a run per region. When the chosen sets have only annotations about whole inputs, `qa batch` stops and says to leave `one_run_per` out.
- A run about a `polygon` or a `point` or `lines`: `input_region` has the region, without `quote`. Matching with the reference's run: the annotation's id, else the same region (`area_rank`).
- Collections: members about any region type. An annotation about the whole input is saved as its input.

## Browsing annotations: the API
`backend/backend/api/annotations_browse.py`, SQL in `backend/backend/inputs/annotation_browse.py`. Who sees what: exactly as `POST /annotations/find`.

Every endpoint of this page reads what it's asked the same way (`backend/backend/inputs/asked.py`): lists of names or ids are `a,b` or repeated, labels only repeated (they can have commas), a set is its name (in any capitals) or its id, a
collection its name or its id with maybe `@version`. `400 unknown_parameter` for a parameter that doesn't exist, as a mistyped filter would answer everything: endpoints older than these pages ignore them, scripts may send some. `limit` and `offset`
out of range are refused, never clamped, and answered.

**Filters**, on both: `project` (required), `sets`, `label` (one of them; `label=` empty: without any label), `type` (`bbox`, `polygon`, `point`, `interval`, `lines`, `whole`),
`by` (who made it: user names or ids; `none`: people who left), `week` (made in the week of that day), `q` (in the labels, the description, the quote and the input's path), `folder`, `collection` (on the inputs of its last version, or of the one named),
`disagree=1` (what people say of a whole input when others say something else of it in the same set; "nothing to mark" is something they say), `annotation` (one, by its id). Archived sets only when `sets` names them. A set or a collection that people don't see: 404.

| Path | What |
|---|---|
| `GET /annotations?...&sort=&group_by=&limit=60&offset=0&total=0` | `{annotations: [Annotation + input: BriefInput], sets: [Set], total, limit, offset}`. `BriefInput`: what an input is and how to show it, `{id, public_id, database, path, name, folder, full_path, image_width, image_height, thumbnail_url, url, file_missing_since}`, wherever one comes with something else. `sort`: `recent`, `oldest`, `largest`, `smallest`, `label`, `input`. `group_by` (`label`, `set`, `input`): those of a group follow each other, and say how many it has, `group_count`. `limit` ≤ 200 |
| `GET /annotations/summary?...&labels_q=&labels_sort=rare&coverage=all` | `{total, inputs, coverage: {annotated, of, all_inputs, kinds}, unlisted: {count, missing_files}, disagreements: {count, inputs}, sets: [Set + count, inputs], labels: [{label, count, inputs}] (200 most used, or least with `labels_sort=rare`), labels_total, unlabeled, types: [{type, count}], people: [{user, count}], weeks: [{week: its monday, count}] (26 last), last_at}`. Each list ignores its own filter. `coverage.annotated`: the project's inputs with annotations in the sets filtered by, whatever the label, type, person... filtered by. With `sets`, of the kinds of files these sets have annotations on (`kinds`, empty when that's all of them), unless `coverage=all`; with `collection`, that collection's inputs. `unlisted`: annotated, but not among them (their file is missing...) |

`GET /inputs?without_annotations=1`: the inputs with none, in the `annotation_set` and with the `label` asked if any: what's left to annotate. Not with `has_annotations`. `kind=text,audio`: only these kinds of files. Its inputs, and a collection's, have `disagreements: [{set_id, said: [{user, labels}]}]` where people disagree.

The page's address has the same names, with `set=` for `sets=`, `unlabeled=1` for `label=`, `group=` for `group_by=`, and how it looks: `tiles=s|m|l`, `uncropped=1`, `annotation=<the one opened>`, `view=sets`. `coverage=all`: any kind of file is left to annotate. With `disagree=1` it's grouped by input.

Not a materialized view. The page people open first (the latest or the oldest, filtered by sets or a week only) is read in the order of an index, a few ms whatever the size; the other orders and filters read every
annotation of the sets once per page. `total=0`: not counted (null), what the web app asks for the pages after the first. A summary first groups the annotations that all its lists count the same (`cells_sql`), and what took
over 0.5 s is kept in Redis until an annotation, a set or an input of the project changes, 5 minutes at most (`kept_when_slow`). Figures: `docs/todo/annotations.md`, *Known limits*.

## Collections: the API
`backend/backend/api/collections.py`, SQL in `backend/backend/inputs/collection_contents.py`.

| Path | What |
|---|---|
| `GET /collections?...&covers=4` | each with `covers`, up to that many of its members, spread over the version: `[{input: BriefInput, region}]`, and `last_run: {at}` or null. One query for all the collections |
| `GET /collections/<id>/summary?version=&...` | `{version, inputs, members, regions, region_inputs, kinds: [{kind: image, video, audio, text, folder or other, count}], location, here, folders: [{folder, name, count}], metadata: [as in GET /inputs], annotations: {annotated, of, labels: [{label, count}]}, region_types: [{type, count}], region_labels: [{label, count}], missing_files, never_run}` |
| `GET /collections/<id>/inputs?version=&...` | its members, with the same filters |
| `GET /collections/<id>/batches?limit=&before=` | `{batches: [{id, public_id, label, project, commit, branch, message, user_name, committer_name, last_run_at, runs, pending, failed, deleted, versions}], next}`: those that ran on it, the latest first. `next` is the next page's `before`, encrypted: the last batch looked at can be of a project people don't see. A page looks at 1,000 batches at most, other projects' too: it can be empty and have a `next` |
| `GET /collections/<id>/compare?from=&to=` | `{from, to, counts, added, removed, moved, changed}`, any two versions. `moved`: the same annotation elsewhere in its input, `was` is where. `changed`: other labels or description. Their `input` is a `BriefInput` |
| `POST /collections/<id>/versions {restore: 2, base_version, notes}` | saves the inputs of @2 as a new version. `400 nothing_changed` when they are the latest's, whatever their order |

**Filters** of the summary and the inputs: `q`, `folder`, `meta`, `kind=text,audio`, `missing=only`, `never_run=1`, `region_label`, and for the annotations of the inputs `annotation_set`, `label`, `has_annotations=1` or `without_annotations=1`.
Each list of the summary ignores its own filter. `region_types` ignores them all: it's for the code that reads the regions.

On 50,000 inputs the summary takes 2 to 3.5 s, and 6 to 8 s filtered by an annotation's label, so the page doesn't wait for it. Two versions of 50,000 inputs are compared in 0.2 to 0.6 s, 1.5 s when each is an outline.

## Web app
- **Annotations** (`/<project>/annotations`): what there is (counts, coverage, activity), filters by set, label, type and person on the left, and the regions themselves, cut out of their input: a gallery. Opening one opens its input with it selected.
  `?view=sets`: the table to manage them. One set filtered: its description, who sees it, and how to use it, above its regions.
  The parameters of its requests are in one place, `annotationsPage/browse.js`.
- **Inputs viewer**: every input has the annotations panel, whatever its format, starting with **About this file**.
- **Collections**: covers. A collection's page says what's in it in one row, before listing it, compares any two versions, and brings an old one back.
