// The annotations of the input shown in the Inputs viewer: what the image, audio and video viewers edit (editableRegions and its
// callbacks: the contract is docs/design/annotations-editor.md) and what the Annotations panel lists, in one place.
// - QA-Board's sets ("groups" here, like the image viewer's) first: editable when users write in the set, else read-only
// - then the site's external sources, read-only (useExternalAnnotations.js)
// Region ids: QA-Board annotations keep theirs, a number, or "new-N" while being saved.
//
// It puts the parts together, and returns them: each is a group of fields, that a hook makes, and that says what they are there. Components take
// the groups they use, by their names here, never all of them: what one depends on is in its props.
import { useMemo, useReducer, useState } from "react";

import { useUser } from "../hooks/server";
import { useAnnotationGroups, useInputAnnotations, useMe } from "./useAnnotations";
import { is_external_id, useExternalAnnotations } from "./useExternalAnnotations";
import { useShownFile } from "./useShownFile";
import { useSets } from "./useSets";
import { can_edit_region, useRegions } from "./useRegions";
import { useHovering } from "./hovering";
import { useOpenedRegion } from "./useOpenedRegion";
import { IMAGE_TOOLS, useDrawing } from "./useDrawing";
import { useTicks } from "./useTicks";
import { useCopies } from "./useCopies";
import { useLabels } from "./useLabels";
import { useLabelKeys, without_nothing } from "./labelKeys";
import { useAboutInput } from "./useAboutInput";
import { marking, not_marking } from "./marking";
import { clean_labels, is_whole, NOTHING_TO_MARK, REGION_FIELDS } from "./annotations";
import { note_annotated_from } from "./annotatedFrom";

/** What the components of the viewer take some of: `Pick<Editor, 'sets' | 'labels'>`
 * @typedef {ReturnType<typeof useAnnotationEditor>} Editor */

// `media`: 'image', 'video', 'audio' or 'text', whose viewers differ in what a region is (a box, a time, or both, lines), or 'other': no regions,
// only what's said of the whole input (useAboutInput.js). `came_for`: the annotation people opened, if they opened one (its public id or its integer one)
export const useAnnotationEditor = ({ project, input, media: expected = 'image', is_folder = false, came_for = null }) => {
  const user = useUser();
  const [doing, does] = useReducer(marking, not_marking);
  const { brought } = doing;
  const [shown_input, setShownInput] = useState(input?.id);
  if (shown_input !== input?.id) {
    setShownInput(input?.id);
    does({ type: 'input' });
  }

  const group_info = useAnnotationGroups(project);
  const me = useMe(user);
  const store = useInputAnnotations(project, input?.id, {
    user: me,
    own_set_name: group_info.own_set_name,
    set_of: a => group_of(a.group),
    next_set: groups => sets.instead(groups),
    onSaved: (temporary, saved, made) => {
      note_annotated_from(me?.id, project, { id: saved.group, public_id: saved.set_public_id });
      if (!made) return;
      draw_keys.move(made);
      sets.made(made);
    },
  });
  // (viewers, and what people were doing, may still say the temporary id of a region just saved)
  const saved_id = id => store.ids[id] ?? id;
  const find = id => store.annotations.find(a => a.id === saved_id(id));
  const now_selected = saved_id(doing.selected);
  // a box that isn't there anymore (undone, deleted by someone else) isn't selected
  const selected = is_external_id(now_selected) || store.annotations.some(a => a.id === now_selected) ? now_selected : null;
  const annotation = store.annotations.find(a => a.id === selected) ?? null;
  const drawn_labeled = saved_id(doing.drawn_labeled);
  const labeling = doing.labeling && { ...doing.labeling, id: saved_id(doing.labeling.id) };
  const hovering = useHovering(input?.id, saved_id);

  const sets = { group_info, ...useSets({
    project, input, user: me, group_info, store,
    // a hidden set's annotation isn't selected anymore
    onHidden: ids => { if (store.annotations.some(a => a.id === selected && ids.includes(a.group))) does({ type: 'unselect' }); },
  }) };
  const { group_of, draw_group, can_write } = sets;
  const file = useShownFile({ project, input, media: expected, is_folder, store, can_write });
  const { media, frame } = file;
  // what's there, and where they write, isn't known yet: what people type waits (InputViewer.jsx)
  const is_settling = !!input && !!user?.is_logged && (store.isPending || sets.are_loading);
  const draw_keys = useLabelKeys(project, draw_group);
  const about = useAboutInput({
    store, user: me, group: draw_group, label_keys: draw_keys, only: media === 'other', can_write: !!input && !!user?.is_logged && can_write && !is_settling,
    is_shown: a => sets.shown_ids.has(a.group), onUse: group => sets.used(group),
  });

  const can_edit = a => can_edit_region(a, group_of(a.group), { media, size: frame.size });
  const editable = id => {
    const a = find(id);
    return !!a && can_edit(a);
  };
  // Selected by people. `type`: with what else
  const select = (id, type = 'select') => {
    does({ type, id, keeps_field: labeling?.id === id });
    // a region, or none: the keys are for the regions again
    about.setOn(false);
  };
  const editLabel = id => {
    if (editable(id)) select(id, 'edit_label');
  };

  const ticks = useTicks({ project, input, user, size: frame.size, store, sets, find, selected, does });
  const drawing = useDrawing({ input, doing, does, store, file, sets, about, draw_keys, is_settling });
  const copies = useCopies({ project, input, store, file, sets, about, ticks, can_draw: drawing.can_draw, can_edit, find, select });
  // One annotation, by its id, when they can edit it
  const edit = {
    // `changes`: some of its fields
    update: (id, changes) => editable(id) ? store.update(id, changes) : null,
    // `fields`: {labels, description?}. Only what changed is sent. `finishes`: it was just drawn
    label: (id, fields, { finishes = false } = {}) => {
      const a = find(id);
      if (!a || !editable(id)) return;
      let labels = clean_labels(fields.labels ?? a.labels);
      // of a file: its labels, or nothing. What they just said wins
      if (is_whole(a) && labels.length > 1 && labels.includes(NOTHING_TO_MARK))
        labels = a.labels.includes(NOTHING_TO_MARK) ? without_nothing(labels) : [NOTHING_TO_MARK];
      const changes = {
        ...(labels.join() !== a.labels.join() ? { labels } : {}),
        ...(fields.description !== undefined && fields.description !== a.description ? { description: fields.description } : {}),
      };
      if (changes.labels?.length) draw_keys.used_in(group_of(a.group), labels);
      if (Object.keys(changes).length) store.update(id, changes, { finishes });
    },
    // with those ticked, when it's one of them
    remove: id => {
      if (ticks.has(id) && ticks.removeHere()) return null;
      if (!editable(id)) return null;
      if (selected === id) does({ type: 'unselect' });
      return store.remove(id);
    },
    // the last thing done here, whatever it was
    undoLast: store.undoLast,
  };
  const labels = useLabels({ project, doing, does, store, file, sets, about, ticks, drawing, edit, annotation, drawn_labeled, draw_keys, editable, find, is_settling });

  // What the viewer shows and edits
  const external = useExternalAnnotations(input, selected);
  const { regions: qaboard_regions, unplaced } = useRegions({
    annotations: store.annotations, sets, media, size: frame.size, selected, ticked: ticks.picked.map(pick => pick.annotation.id).join(), color_keys: labels.color_by === 'label' ? draw_keys.keys : null,
  });
  const opened = useOpenedRegion({ input, media, came_for, annotations: store.annotations, regions: qaboard_regions, size: frame.size, selected, brought, drawing: drawing.is_on });
  const regions = useMemo(() => [...(opened.region ? [opened.region] : []), ...qaboard_regions, ...external.regions], [opened.region, qaboard_regions, external.regions]);
  const { active_label } = doing;

  return {
    user,
    // -- What's there
    // useShownFile.js: what kind of file it is, its size, its text
    file,
    // those of QA-Board on the input: about regions, and what's said of the whole input
    annotations: {
      all: store.annotations,
      // how many: not those of archived sets, unless they show
      count: store.annotations.filter(a => sets.shown_ids.has(a.group) || !group_of(a.group)?.archived).length,
      // how many aren't drawn, as the size of the input isn't known
      unplaced,
      isPending: store.isPending,
      is_settling,
      error: store.error,
      refetch: store.refetch,
    },
    // useExternalAnnotations.js: those of the site's sources
    external,
    // useSets.js: QA-Board's sets, which ones show, the one they write in, their dialogs
    sets,
    // useAboutInput.js: what's said of the whole input
    about,
    // -- What people do
    // what's selected, or stands out, and its label field
    selection: {
      // null: nothing
      id: selected,
      // null too when it's one of `external`
      annotation,
      // the same before and after the region selected gets its id: its fields keep what's typed, and the focus
      key: Object.keys(store.ids).find(id => store.ids[id] === selected) ?? selected,
      // the arrows move it, Delete deletes it: only then do they not go to the viewer's other uses
      can_edit: annotation !== null && can_edit(annotation),
      select: id => select(id),
      // shows it large, or plays it from its start
      focusOn: id => select(id, 'show'),
      // they didn't select it themselves
      brought: brought !== null && brought === selected,
      // the one people came for, while it stands out
      spotlit: opened.spotlit,
      // the one people opened, whatever they selected since
      opened: opened.id,
      // pointed at, in the list or the viewer (hovering.js)
      hovering,
      // {id, key, drawn}: whose label field is open, or null (marking.js)
      labeling,
      editLabel,
      stopLabeling: () => does({ type: 'stop_labeling' }),
      // just drawn with the label of a key, while they go on: nothing shows next to it, that would be in the way of the next one
      quiet: drawing.is_on && drawn_labeled !== null && drawn_labeled === selected,
    },
    // changes one annotation
    edit,
    // useLabels.js: the labels on the keys 1-9, what they're for, the colors by label
    labels,
    // useDrawing.js: whether they draw, with what
    drawing,
    // useTicks.js: several at once
    ticks,
    // useCopies.js
    copies,
    // what was just done, and whether it's saved
    said: {
      last: store.said,
      say: store.say,
      saving: store.saving,
    },
    // Esc is for the viewer (stop drawing, unselect) or the dialog, not to close the Inputs viewer
    captures_escape: drawing.starts || about.turned_on || (drawing.is_on && drawing.can_draw) || selected !== null || sets.dialog !== null,
    // the viewers' props
    viewer: {
      editableRegions: regions,
      selectedRegion: selected,
      onRegionSelect: id => select(id),
      // the other viewers point at it. What people point at themselves comes later (InputViewer.jsx)
      ...(media === 'image' ? { hoveredRegion: null, spotlightRegion: opened.spotlit } : { hoveredRegion: opened.spotlit }),
      onRegionHover: hovering.set,
      drawing: drawing.is_on && drawing.can_draw,
      // people go on drawing until they stop
      keepDrawing: true,
      onDrawingChange: drawing.setOn,
      ...(media === 'image' ? { drawingRef: drawing.ref, regionTools: IMAGE_TOOLS, regionTool: drawing.tool, onRegionToolChange: drawing.setTool } : {}),
      drawingLabel: active_label ? { text: active_label, color: (labels.color_by === 'label' && labels.color_of(active_label)) || sets.colors[draw_group?.id] } : null,
      onRegionCreate: drawing.can_draw ? drawing.create : undefined,
      onRegionChange: (id, changes) => edit.update(id, Object.fromEntries([...REGION_FIELDS, 'quote'].filter(key => key in changes).map(key => [key, changes[key]]))),
      onRegionDelete: edit.remove,
      onRegionDuplicate: drawing.can_draw ? copies.duplicate : undefined,
      onRegionCopy: copies.copySelected,
      onRegionPaste: copies.paste,
      onRegionToggle: user?.is_logged ? ticks.toggle : undefined,
      onRegionEdit: editLabel,
      onRegionLabelKey: digit => labels.pickLabel(labels.label_keys.keys[digit - 1]),
      canUndo: store.can_undo,
      canRedo: store.can_redo,
      onUndo: store.undoLast,
      onRedo: store.redoLast,
      focusRegion: opened.focus ?? doing.focus,
      onImageSize: file.setImageSize,
      ...(media === 'image' ? {} : { onMedia: file.setPlaying, onMarkingChange: waits => does({ type: 'start', waits }), pageKeys: true }),
      ...(media === 'text' ? { onLinesPicked: () => about.setOn(false) } : {}),
    },
  };
};
