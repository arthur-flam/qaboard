# The annotations' editor, and annotations in time (sounds, videos)

`annotations.md` has the data model, permissions and API. This page is about marking: how the editor works on images, sounds and
videos, and the contract between its parts.

**What it's for.** People mark what matters for a review or a test: a few regions with why, or a few hundred boxes. It must be
fast enough for that, and learnt without a manual. Still not a labeling tool (no masks, tracks, queues): `annotations.md`.
Outlines, points, lines of a text and labels of whole files came after this page, that says "box" where it means any region: [data-pages.md](data-pages.md).

## Regions in time: `interval`
`{type: 'interval', start, end, x?, y?, w?, h?, image_width?, image_height?}`
- **`start`, `end`**: seconds from the start of the file, floats, `0 <= start < end`, kept to the microsecond (6 decimals). The
  end is excluded: a video's frame `n` is `[time of n, time of n+1)`, so "one frame" is an interval too, and there are no instants.
- **`x, y, w, h`**: where in the picture, for videos, like a `bbox`: integers in the video's pixels as shown (its rotation applied). All
  four or none. Without: the whole picture. A `bbox` on a video (no times) is about the whole video.
- One box per interval: it doesn't follow what moves. Another interval does.
- `PATCH` merges, like for a `bbox`: `{region: {end: 15}}` changes the end only. `x, y, w, h` all null takes the box off. A region's
  type never changes.
- No migration: `annotations.region` and `collection_members.region` are JSON with a `type`, and clients skip the types they don't know.

**What it's called everywhere**
- In words (`area_label`, when it has no labels): `0:12.4–0:15` (minutes:seconds, up to 3 decimals without trailing zeros, hours when there are some), then the box's
  usual words: `0:12.4–0:15, 800×600 at (2000, 1000)`.
- As a key and in addresses (`region_text`, `member_key`): `12.4-15s`, with a box `12.4-15s,x,y,w,h`. A `bbox` stays `x,y,w,h`. Numbers without trailing zeros.
- Same area (`area_rank`): the same annotation, else the same `region_text`.

**In runs**: `context.annotation['region']` is `{'type': 'interval', 'start': 12.4, 'end': 15.0}` with the box when there's one, and `start_run(input, region={'start': 12.4, 'end': 15.0})` takes the same.

## Marking: how it works
The same words, keys and props for the three viewers. The app decides (sets, saving, undo, labels); viewers only draw and tell.

**Draw many** (`R`). Drawing stays on until `R` or `Esc`, also on the next inputs. While drawing, a drag draws wherever it starts, but on
the handles of the region just drawn, that stay there to adjust it. A click selects.
**Say what it is, right there.** A field opens next to the region just drawn: type, `Enter`. `Enter` saves the text as it is typed, new label or not: it never turns "car" into "car-truck".
`Tab` takes the first suggestion, the arrows any. What's marked in the list is what's saved, also when people leave the field by drawing the next region. `Enter` alone uses the last label again.
A digit typed first is a label's key, or the start of one ("50 Hz hum"): it waits half a second for what comes next. Labels are also
on `1`–`9`: of the region selected, or, when none is, of the next regions (they're then drawn with it, no field opens), or of those ticked on the input shown. The same key twice does it once. The numbers don't move during a visit: labels used are added after the others.
**Nothing is lost, nothing gets in the way.** Changes show at once and are saved. A quiet line says what was done, with Undo. Toasts are for errors, and for what people should know (someone else's set, a conflict).
`Ctrl+Z`, `Ctrl+Shift+Z`. Draw again right away: what was typed is saved.
When the server can't be reached, changes stay on the screen, are sent again (`keepTrying.js`), and the line says how many wait. The page warns before it's closed.
**What isn't saved yet is kept apart from what the server said** (`pendingAnnotations.js`), and laid over it when shown: an answer that left the server before a change can't undo it on the screen. It's by project and
outlives the viewer. Changes to a region are sent one after the other, each from the version people saw when they made it: what we saved since counts, what someone else saved doesn't.
**Each change is done once.** A proxy can give up on a request that the server then does. So the browser chooses the public id of each region it makes, and sends it again with the same one: the server answers the one
it made, as it is now ([public-ids.md](public-ids.md)). Changed since: theirs shows, and what was done here meanwhile conflicts as usual. Deleted since: it goes away. Other changes say the version they start from, also bringing back.
**As who made it.** Someone else can sign in in another tab, and this one doesn't know. Each change says whose it is (`X-QABoard-Signed-In-As`), and the server refuses it when that's not who is signed in
(`409`, `signed_in_as_another`: not a `403`, they may well have the right). This tab then asks who is, tells them, and keeps the change until the first person is back. Scripts don't send it. Sets' own changes don't either.
**Nobody writes over what they didn't see.** When someone else changed a region first, theirs stays, all that waited for that region is dropped, and the message says what. Undo and redo too leave
alone what someone else changed since, also among several regions. Undo is each person's: the next one to sign in in this tab can't undo what the one before did, nor sees what of theirs isn't saved.
What's rendered comes from stores and the query's cache only, never from a module's variables nor a ref: the React Compiler keeps what was computed
from the same values (`answer_asked` is the exception: it's given what changes with it).
**The viewers get the same `editableRegions` while they're the same**, whatever people select or draw: they draw all of another array again. So what makes them is kept by hand (`useMemo`), not left to the
compiler. Pointing at a region isn't even in the editor's state: its row and the picture render.
**The keys are always for the viewer.** What had the focus may go away (a region deleted, a field saved): the focus goes back to the dialog (`InputViewer.jsx`), never to the page.
**Go through inputs without leaving the keyboard**: `PageDown`, `PageUp` always go to the next and previous input, `j` `k` on images too (players have their own `k`). `←` `→` go there too, unless a region is selected: they move it. On sounds and videos the arrows only go through time.
**A drag never moves what isn't selected**, and draws over whatever is there while drawing: the most common complaint about such editors.

| | Image | Sound | Video |
|---|---|---|---|
| Draw | `R`, drag | `R`, drag on the waveform or the track | `R`, drag on the picture: the frame shown; on the track: a time |
| Start / end at the playhead | | `I` starts a new one, `O` ends it. Paused inside the region selected, they trim it | the same |
| Move | drag, arrows (`Shift`: 10) | drag, arrows (about a pixel; `Shift`: ten) | drag; arrows move the box |
| Resize it | its handles, `Alt`+arrows | its ends, `Alt`+`←` `→` for its end | its handles, `Alt`+arrows |
| Play it | | `Space` plays, `L` loops it | `Space`, `L` |

Shared: `[` `]` previous / next region, `Enter` its label, `Del`, `Ctrl+D` or `Alt`+drag a copy, `Ctrl+C` / `Ctrl+V` (also on another input), `z` shows it large, `1`–`9` labels, `Shift`+click ticks it, `Esc` unselects, then stops drawing.
On images: `Shift` while drawing: a square, while resizing: same proportions; `Alt`: from the center; `Space`: moves what's being drawn, or pans; `o` hides the outlines.
A click where several are stacked: the smallest first, then the next one. `Ctrl`+drag draws one without turning drawing on. While drawing, two clicks make a region too, like a drag.
On sounds and videos: `Shift`+`Space` plays the selected region once, `Shift`+`I` `Shift`+`O` go to its start and end.
What people have in their fingers from CVAT, Label Studio, Roboflow, Figma and Frame.io was kept where they agree: digits for labels, `Enter` in the field, `Ctrl+D`, `I` `O`.

## The viewers' props
`ImageViewer`, `AudioViewer` and `VideoCompare` take the same ones. All are optional: without `onRegionCreate`, nobody draws.

```js
editableRegions: [{
  id, label?, description?, color?, readOnly?, layer?: {label, owner?}, ticked?: bool,
  x?, y?, w?, h?, imageWidth?, imageHeight?,      // in its image's pixels
  start?, end?,                                   // seconds; without: the whole duration
}]
selectedRegion: id | null            onRegionSelect(id | null)
hoveredRegion: id | null             onRegionHover(id | null)        // both ways: the panel's list and the viewer
drawing: bool                        onDrawingChange(bool)           // stays on after a drawing (the app decides)
drawingLabel: {text, color?} | null                                  // what the next region will be: shown at the pointer
onRegionCreate({x, y, w, h, imageWidth, imageHeight, start?, end?} | {start, end}) => id | null     // the id, at once
onRegionChange(id, {x, y, w, h} and/or {start, end}, {reason: 'move' | 'resize' | 'nudge'})     // finished, not while dragging
onRegionDelete(id)
onRegionDuplicate(id, {x, y, w, h} | {start, end}) => id | null      // where the copy goes
onRegionCopy(id), onRegionPaste({time?}) => bool                     // the app has the clipboard
onRegionToggle(id)                                                   // Shift+click: ticks it
onRegionEdit(id)                                                     // Enter, double-click: focus its label field
onRegionLabelKey(1..9) => bool                                       // true: the app used the key
onUndo(), onRedo()
renderSelectedRegion(region) => ReactNode                            // shown next to the selected region, out of its way, hidden while dragging
focusRegion: {id, nonce} | null                                      // zoom (or seek) to it, when the object changes
// sounds and videos
onMedia({duration, snap(time) => time, frameAt(time) => number | null})     // once known: typed and pasted times are in the file, on its frames
onMarkingChange(bool)                                                // a start waits for its end: Esc is for it
pageKeys: bool                                                       // the viewer's keys work from anywhere in the page
```
- **A nudge** (arrows) is sent once people stop, and at once when anything else happens: another key, a click, unmount.
- **What the app shows next to the region** is a DOM node of the app: keys typed in its fields aren't the viewer's. The viewer places it (below, else above, else beside; within the
  viewer), and doesn't let its pointer events draw or pan.
- **The surface.** What edits boxes over a picture (`image-viewer/regionEditor.jsx`) doesn't know OpenSeadragon nor videos, but this:
  `{subscribe(listener) => unsubscribe, getTransform() => {origin: {x, y}, scale} | null, zoomAt(clientX, clientY, direction), panBy(dx, dy)}`, in CSS pixels of the editor's element.
- **The track** (`viewers/timeline/`): intervals along a time axis, under a waveform or a video's controls. Standalone, like the viewers.

## Where to add what
The editor's state is in groups (`file`, `annotations`, `sets`, `about`, `selection`, `edit`, `labels`, `drawing`, `ticks`, `copies`...), listed once, in what
`useAnnotationEditor` returns. Each is what a hook returns (`annotations`, `selection` and `edit` are made there), and has the same name in all the components.
- **Something people do**: in the hook of its group. Of one annotation: `edit`. Something they're in the middle of (a mode, a field open): an action of `marking.js`.
- **A component** takes the groups it uses, and says so in its `@param`, e.g. `Pick<Editor, 'sets' | 'labels'>`: never the whole editor. `editorFields.test.js` checks
  the fields it reads, when it's in the files listed there.
- **What a viewer is given**: a prop in `viewer`, that calls a group's function. Its contract is above. A key: the viewer's, or `InputViewer.jsx` when it's about the whole input.

## Where things are
| | |
|---|---|
| `webapp/src/inputs/useAnnotationEditor.js` | puts the parts below together, and returns them in groups: what's selected, the viewers' props, and a group for each part |
| `webapp/src/inputs/marking.js` | what people are doing, as a reducer: what's selected, drawing, the label on what's drawn next, the field that's open |
| `webapp/src/inputs/useSets.js` | the sets: which show, the one people write in, their dialogs |
| `webapp/src/inputs/useRegions.js`, `useExternalAnnotations.js` | the regions the viewers show: QA-Board's, and those of the site's sources |
| `webapp/src/inputs/useShownFile.js`, `useOpenedRegion.js` | the file shown and its size, in whose pixels regions are; what people opened it for |
| `webapp/src/inputs/useDrawing.js`, `useLabels.js` | drawing: the tools, and the region it makes; what the keys 1-9 are for now, the colors by label |
| `webapp/src/inputs/useTicks.js`, `picked.js` | those ticked, and what people do with them together |
| `webapp/src/inputs/useCopies.js`, `clipboard.js`, `hovering.js` | copy and paste; the region pointed at, in the list and in the viewer |
| `webapp/src/inputs/pendingAnnotations.js`, `keepTrying.js` | what isn't saved yet, and sending it: once, in order, until it's saved |
| `webapp/src/inputs/useAnnotations.js` | what's said of it, conflicts, undo and redo |
| `webapp/src/inputs/__tests__/annotationsModel.test.jsx`, `annotationConflicts.test.jsx` | what can go wrong between people and the server, at random and case by case. Run more seeds when you change how things are saved: `ANNOTATION_SEEDS=1000 npx vitest run annotationsModel` |
| `webapp/src/inputs/RegionLabel.jsx`, `AboutInput.jsx`, `labelOptions.jsx`, `labelKeys.js` | the label fields, next to a region and for the whole file, what they suggest, the keys 1-9 |
| `webapp/src/inputs/waitingKeys.js` | the letters that draw, and the keys typed before the viewer can be used |
| `webapp/src/inputs/TextInput.jsx`, `textKeys.js`, `useLineMoves.js`, `useLineMarks.js` | a text: which key does what, lines being moved, how they're marked |
| `webapp/src/image-viewer/regionEditor.jsx`, `regionEditing.js` | boxes over a picture, and their geometry |
| `webapp/src/viewers/timeline/` | intervals over time |
| `backend/backend/inputs/annotations.py` (`clean_region`) | what a region can be |
| `qaboard/matching.py`, `webapp/src/utils/runArea.js` | what an area is called, and which is the same |
