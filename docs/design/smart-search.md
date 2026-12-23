# Smart search of inputs, and what comes after it

Status: release 1 built (December 2026): text and "find similar" search on the Inputs page, with a CLIP-like model
in a service of its own, then the grid sorted by look ([By look](#by-look)). "Directions" are not decisions.

## What's built
- **A model service** (`services/embeddings/`, compose profile `embeddings`): OpenCLIP, any model by name
  (`QABOARD_CLIP_MODEL`), CPU or GPU, downloaded on first start. Three JSON calls (`/info`, `/embed/images`,
  `/embed/texts`): sites can put any model behind them. `toy/colors` needs no weights, for dev and tests.
  Why a service and not a backend dependency: PyTorch and the weights would add ~2 GB to the backend's image and
  ~0.5-2 GB of memory to every uWSGI process; one container serves all of them, can sit on a GPU machine, and can be
  replaced without touching QA-Board. Immich made the same split for the same reasons.
- **Background indexing** (`backend/jobs/index_inputs.py`, a job of the jobs worker, scheduled every 15 min when
  `QABOARD_EMBEDDINGS_URL` is set): the newest inputs without an embedding for the current model first; their grid
  thumbnail (made and kept when missing: indexing also warms the thumbnails), else a preview runs sent; at most
  `per_minute` images, for at most `minutes` per run, so it never competes with people for decodes (it waits, then
  gives up, when people's thumbnails take the slots). Inputs without an image get a row with `error`, retried weekly.
- **Storage**: `input_embeddings (test_input_id, model, embedding bytea float16, source, error, computed_at)`. A new
  model is new rows: switching models re-indexes without losing the old vectors until someone deletes them.
- **Search** (`GET /api/v1/inputs?ask=` / `similar=`, `backend/embeddings.py`): the filters (folder, metadata,
  path search, live...) select candidates in SQL as usual, then they're ranked by cosine similarity against a
  matrix in each process (int8 codes with a scale per row, from the database's float16), refreshed incrementally
  (`computed_at`). The page's count is the number ranked;
  the metadata facets stay those of every match.
- **Web app**: a **Smart** toggle in the Inputs search box (`?ask=`), **Find similar** in the viewer (`?similar=`),
  "N matches not indexed yet".

### Why no pgvector
It would be the natural choice, but it's an extension: the compose image (`postgres:*-alpine`) doesn't have it, and
sites with a managed or IT-run PostgreSQL often can't install it (SIRC and DSK run PostgreSQL 12: pgvector 0.8 dropped
it, 0.7.x is the last). Brute force in numpy is enough at QA-Board's sizes: a project's inputs (typically up to ~30k),
already narrowed by filters. Measured on one core, 512 dimensions, ranking 30k candidates: ~20 ms whether the
process holds 30k or 1M vectors (int8 codes; float16 converted on the fly was ~55 ms). Scores are within ~0.002 of
float32's. The costs:
- memory: each process holds every model vector of the server (~550 bytes per input at 512 dimensions), e.g. 55 MB
  per uWSGI process for 100k inputs, 540 MB for 1M;
- a cold first smart search in each process (loading 1M rows took ~8 s); later ones only read the new rows;
- the candidates' query (the same as "Select all matching") comes first, in SQL, before ranking.

What pgvector would bring: no memory per process nor cold load, filters, ranking and paging in one SQL query (`ORDER BY
embedding <=> :q LIMIT 50`), and HNSW indexes for millions of rows. At ~30k per project, latency would barely change
(HNSW with filters is approximate and needs care: `hnsw.iterative_scan` in 0.8). The step when it's needed: the table
already has the right shape (`ALTER COLUMN embedding TYPE vector(512)` or `halfvec`), or one shared index in the
embeddings service.

### How a text is ranked
A search is given to the model as a caption, `a photo of {search}.` (as typed when it already names a kind of image:
*a blurry photo of...*, *screenshots...*), and the images are ranked by their dot product with that caption's vector minus 0.8 of its projection on
`a blank, empty image.`'s (`embeddings.embed_text`): as much as the search is close to blank images in the model
(0.68 for *tree*, 0.46 for *a cyclist in the rain* with CLIP), nothing where they're unrelated. Typed as they are, searches ranked near-white
images (masks, icons, flat or tiny images) above what they asked for: CLIP was trained on captions, and blank images
are close to every short text. Scores are no longer cosine similarities, which nothing shows.

Measured with the default model (ViT-B-32/laion2b) on CIFAR-100's test set (20 per class, 100 classes, 5 of them trees)
and 400 near-white images of 64-256 px, each through the grid's thumbnail (transparency on white), 10 one-word
searches, their top 20:

| ranking | right subject | near-white | first near-white |
|---|---|---|---|
| as typed (before) | 137/200 | 36 | 1st to 80th |
| `a photo of a {}.` | 156/200 | 0 | 21st to 293rd |
| `a photo of a {}.` minus `a photo.` | 149/200 | 28 | |
| `a photo of {}.` minus 0.5 × `a blank white image.` | 166/200 | 0 | 184th to 1,137th |
| `a photo of {}.` minus 0.5 × `a blank, empty image.` | 173/200 | 0 | 106th to 652nd |
| `a photo of {}.` minus 0.8 × its projection on `a blank, empty image.` (now) | 171/200 | 0 | 126th to 816th |

Subtracting a neutral caption ranks what looks like a photo lower, so blank images come back up; a weight of 1 on the
blank caption starts to cost right subjects (155/200). A fixed share of the blank
caption's vector ranked by "not blank" in models whose texts aren't all alike, like `toy/colors` (the end-to-end
tests'): the projection leaves their searches as they are. That model now reads words without their punctuation. Plural captions (*trees*) did worse than singular ones on this
data: what people type is kept. Photos of real inputs would tell more: CIFAR's images are 32 px.

### Known limits
- An input whose file changes keeps its old embedding: rare for datasets. `file_mtime` keeps the file's modification
  time when it was embedded (null for previews), so a later version can index changed files again; until then,
  `DELETE FROM input_embeddings WHERE test_input_id = ...` re-indexes one.
- Ranking isn't filtering: there is no threshold, every indexed match is listed. CLIP's scores aren't calibrated
  across queries (0.25 can be a great match for one text and noise for another), so a fixed cut-off would mislead.
  A relative cut (scores far below the top) could come later if people ask.
- The 500k most recent candidates are ranked (`MAX_SMART_CANDIDATES`); `smart.capped` says when more matched.
- Thumbnails of raw data are tone-mapped by site decoders: the model sees what they make, which may be far from the
  photos it was trained on. Worth checking per site before announcing the feature.

## By look
**Sort → By look** on the Inputs page (`GET /inputs?sort=look`) lists the inputs so that neighbours look alike: all the
skiers, then the snowboarders, then the surfers. It answers "what does this dataset have a lot of?", and makes "everything
like this" a click and a Shift+click, then **Save as collection**. A rail of thumbnails next to the grid shows what the
list goes through, evenly spaced: a kind of scene that takes three of them is a common one.

It was asked for as a map (UMAP, then a grid). An order of the existing grid does more for less: thumbnails big enough to
judge, and the selection, filters, viewer and links that people know.

### How it works
- `backend/look_order.py`: t-SNE in **one** dimension (each input attracted by its 15 nearest, all repelling each
  other, by FFT). Numpy and scipy, deterministic. It only knows vectors: they could be of outputs.
- `backend/by_look.py`: one order per project and model, kept in Redis for 30 days. Up to 5,000 inputs the first request
  computes it; above, a background thread does, and the page shows the latest used first until then. New inputs
  go next to the one they look the most like, so nothing else moves, until 20% were added.
- Filters leave inputs out of the order, and never change it. Inputs without an embedding are last.
- No new table, job, dependency, or call to the embeddings service.
- `webapp/src/inputs/LookRail.jsx`: the rail. Hidden under three screens of inputs, and on phones.

### Compared with a map
5,000 photos (COCO val2017), OpenCLIP ViT-B-32, from the grid's thumbnails. The share of each photo's 15 nearest
neighbours, by embedding, that are on the screen around it (~50 images):

| | 1,000 | 5,000 |
|---|---|---|
| UMAP, a scatter plot: the nearest 56 points | 0.76 | 0.68 |
| UMAP, then a square grid (ShuffleSnap), 7×7 | 0.61 | 0.51 |
| UMAP, then a square grid (exact assignment, scipy), 7×7 | 0.61 | 0.52 |
| Scrolling grid, 8 columns × 7 rows: any order | 0.05 | 0.01 |
| ... UMAP's points along a Hilbert curve | 0.63 | 0.53 |
| ... UMAP in one dimension | 0.71 | 0.54 |
| ... images laid out in 2D for 8 columns (linear assignment sorting) | 0.52 | 0.42 |
| ... the same, wrapped in 4 columns | 0.29 | 0.23 |
| ... **t-SNE in one dimension** | **0.71** | **0.64** |

With 4, 6, 8 and 12 columns, ours keeps 0.45, 0.57, 0.64 and 0.72 of them at 5,000 (more columns: more on screen).

- **The scatter plot** keeps about as many, but as dots: thumbnails on it overlap, and it needs its own zoom, lasso and
  labels before it leads anywhere.
- **The square grid** loses neighbours to fill the square, must be panned and zoomed (5,000 images are 16 px each on a
  screen), and is laid out again for each filter or width. A list wraps in any number of columns.
- **[ShuffleSnap](https://github.com/kylemcdonald/shufflesnap)** does its job: MIT, 740 KB, only needs numpy, as good as
  the exact assignment in 0.1-0.4 s, where scipy's `linear_sum_assignment` takes 0.4 s for 1,000 points and 57 s for
  5,000 (impractical past ~2,000). It's young (0.7, alpha), and needs points in 2D first: UMAP brings numba and LLVM
  (~190 MB). Take it if a view needs a fixed square, not for a page that scrolls.
- **Dimming what the filters leave out**, instead of hiding it, suits a map on one screen: here the matches would be
  spread over hundreds of rows.

Time to order (a busy 4-core machine; from 10,000, the photos' vectors repeated with noise): 1,000 in 0.5 s, 5,000 in
2.4 s (280 MB at the peak), 10,000 in 5 s, 30,000 in 37 s (900 MB). Then a page takes 50-150 ms, against 30 ms for the
other sorts.

### Outputs by look: an experiment, nothing built
Would a batch's tiles, arranged by look with the metric's change on their edge, show that regressions cluster? 600
photos with noise, a reference denoiser and two changed ones, PSNR against the reference:

| Neighbours by look of... | the input | the output | what changed (output - reference) |
|---|---|---|---|
| A stronger denoiser: variance of the change explained by the 10 nearest | 0.18 | 0.27 | 0.35 |
| A tone change: the same | 0.17 | 0.22 | 0.18 |

**Real but weak**: far from chance, and on the picture dark interiors are mostly better, animals on grass and surf mostly
worse, with exceptions everywhere. For these two changes the photo's mean **brightness** alone explains more (0.55 and
0.42): a chart of the metric against metadata says why, where the arrangement only hints. One synthetic experiment, on
simple changes: a regression on one kind of object could cluster better. If it's tried again, as an order inside
the Tiles layout, by the look of the **inputs**, whose embeddings exist. It needs the inputs' ids on the commit page's runs,
and their order (`sort=look` for a list of ids). Embedding outputs or differences means storage, and one image to embed
per run of each batch.

### Known limits
- The order is computed in the web server's processes: two may compute the same one at once, and a big project takes
  one of their cores for a minute. The indexing job could do it after it adds inputs.
- Without Redis, each process computes and keeps its own. Orders are the same for the same inputs, but not once inputs
  were added.
- The rail needs every match's id: none past 50,000 matches. No order past 60,000 inputs in a project.
- What's alike is the model's opinion: scenes and objects, more than noise, blur or exposure.
- A line has no second dimension: a group can be split in two places. Nothing names the groups.
- Only tried on photos of everyday scenes. On a dataset of one kind of scene, or on raw data, look at it first.

## Is it generic enough?
Yes for the mechanism, not for the model. The model is a choice per site (or per project, later): CLIP-like models
work on scenes; medical, industrial, depth or thermal data need a domain model, and some teams will want a
model they trained. The service protocol is the extension point: any model that maps images (and optionally text)
into one space fits. "Find similar" needs only an image model: a site with a self-supervised domain model (DINOv2,
their own) can answer `/embed/texts` with 501 and still get similarity search.

## Directions, by value for QA teams
What people do on the Inputs page is build test sets: "the hard cases", "night scenes with pedestrians", "everything
like this failure". The ordering below is by how much it helps that, and how much it reuses what exists.

1. **"Like these failures"**: find similar from *several* inputs (the mean of their vectors), started from a
   commit's failed or regressed runs. The most direct use for QA: a regression on 5 images becomes a collection of
   the 200 inputs most like them, to check the fix on. Cheap: the API takes a list, the commit page links to it.
2. **Near-duplicates and coverage**: pairs above a high similarity (bursts, the same scene captured twice) inflate
   collections and averages; clusters show what a dataset has a lot of and what it lacks. This is Voxel51's
   "uniqueness" and "representativeness" (FiftyOne Brain), and it's what makes small, diverse regression sets. A
   job computes clusters per project; the Inputs page gets a "cluster" facet and a "dedupe this selection" action.
3. **Auto-tags as metadata** (zero-shot): admins or project owners list labels (`night, rain, tunnel, backlit,
   indoor`), the job writes the best ones into the inputs' metadata, and the existing metadata facets, collections'
   `only:` rules and `qaboard.inputs.find()` filter on them with no new UI. CLIP's zero-shot labels are noisy: write
   them under a prefix (`auto.scene`) with their score, never over metadata people sent.
4. **An embedding map**: built as a sort of the grid instead, see [By look](#by-look). Left: color or group it by a
   metric of a batch, to see a kind of scene that regressed (weak in our experiment with outputs).
5. **Detection / segmentation as metadata**: running a detector (YOLO-class, or open-vocabulary like Grounding DINO /
   OWL-ViT) to store objects per input (`person: 3, car: 1`, boxes as annotations). Useful ("at least 2 pedestrians,
   at night"), but it's a different kind of work: heavier models, per-domain choices, versioned outputs that people
   will want to correct. QA-Board already has the pieces to receive it: runs and `qa inputs add` send metadata, and
   annotation sources show boxes (`backend/annotations.py`). Better as "bring your own enrichment" (a batch that
   runs the team's detector and sends metadata) than as models QA-Board runs.
6. **Image-quality metrics as metadata**: no-reference IQA (sharpness, noise estimates, exposure, MUSIQ-like
   scores) is probably more useful to image-quality teams than semantics: "the blurriest inputs", "underexposed".
   Same delivery as 5: a job or a batch that writes metadata.
7. **Outputs, not only inputs**: embeddings of runs' output images find "outputs that look different from the
   reference's" across a batch, a semantic diff. Later: see the experiment in [By look](#by-look).

What QA-Board should not try to become: a labeling tool or a dataset version manager. FiftyOne, CVAT and Label Studio
do that; QA-Board's edge is that every input is tied to the runs, metrics and commits that used it.
