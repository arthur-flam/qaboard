// The annotations of the input shown in the Inputs viewer: what the image, audio and video viewers edit (editableRegions and its
// callbacks: the contract is docs/design/annotations-editor.md) and what the Annotations panel lists, in one place.
// - QA-Board's sets ("groups" here, like the image viewer's) first: editable when users write in the set, else read-only
// - then the site's external sources, read-only (useExternalAnnotations.js)
// Region ids: QA-Board annotations keep theirs, a number, or "new-N" while being saved.
import { useReducer, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Intent } from "@blueprintjs/core";

import { useUser } from "../hooks/server";
import { usePerson } from "../hooks/person";
import { usePrefsStore } from "../stores/prefs";
import { toaster } from "../toaster";
import { errorMessage } from "../api/http";
import { centeredShape } from "../image-viewer/regionEditing";
import { useAnnotationGroups, useInputAnnotations } from "./useAnnotations";
import { is_external_id, useExternalAnnotations } from "./useExternalAnnotations";
import { fit_time, useShownFile } from "./useShownFile";
import { useSets } from "./useSets";
import { useOpenedRegion } from "./useOpenedRegion";
import { usePicked } from "./picked";
import { LABEL_COLORS, labelColor } from "../viewers/media/media";
import { plural_number } from "../utils/plural";
import { ctrl_key } from "../utils/keyNames";
import { copied_fields, fits_on, placed, useClipboard } from "./clipboard";
import { useLabelKeys, with_main_label, without_nothing } from "./labelKeys";
import { useAboutInput } from "./useAboutInput";
import { marking, not_marking } from "./marking";
import {
  annotation_label, annotation_region, clean_labels, copy_fields, group_owner, has_box, has_lines, has_place, has_time, inputAnnotationsQuery, is_saved_id, is_whole,
  NOTHING_TO_MARK, REGION_FIELDS, same_aspect, same_region, to_input_pixels,
} from "./annotations";
import { note_annotated_from } from "./annotatedFrom";

// What people draw on images. Videos and sounds have boxes and times
const IMAGE_TOOLS = ['box', 'outline', 'point'];
const HOW = { box: 'drag on the image', outline: 'click each corner, or draw around it', point: 'click where it is' };
// what to do, on this kind of file
export const how_to_draw = (media, tool = 'box') => ({ audio: 'drag on the waveform', video: 'drag on the picture, or on the track for a time' })[media] ?? HOW[tool];

// `media`: 'image', 'video', 'audio' or 'text', whose viewers differ in what a region is (a box, a time, or both, lines), or 'other': no regions,
// only what's said of the whole input (useAboutInput.js). `came_for`: the annotation people opened, if they opened one (its public id or its integer one)
export const useAnnotationEditor = ({ project, input, media: expected = 'image', is_folder = false, came_for = null }) => {
  const user = useUser(), person = usePerson();
  const [doing, does] = useReducer(marking, not_marking);
  const { drawing, active_label, just_picked, brought, focus } = doing;
  const [hovered_id, setHovered] = useState(null);
  // the image viewer's
  const drawing_ref = useRef(null);
  const [shown_input, setShownInput] = useState(input?.id);
  if (shown_input !== input?.id) {
    setShownInput(input?.id);
    does({ type: 'input' });
    setHovered(null);
  }

  const group_info = useAnnotationGroups(project);
  const me = user?.is_logged ? { id: user.user_id, public_id: user.user_public_id, user_name: user.user_name, full_name: user.full_name } : null;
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
  const saved_id = id => store.ids[id] ?? id;
  const labeling = doing.labeling && { ...doing.labeling, id: saved_id(doing.labeling.id) };
  const hovered = saved_id(hovered_id);
  const drawn_labeled = saved_id(doing.drawn_labeled);
  const now_selected = saved_id(doing.selected);
  // a box that isn't there anymore (undone, deleted by someone else) isn't selected
  const selected = is_external_id(now_selected) || store.annotations.some(a => a.id === now_selected) ? now_selected : null;

  const sets = useSets({
    project, input, user: me, group_info, store,
    // a hidden set's annotation isn't selected anymore
    onHidden: ids => { if (store.annotations.some(a => a.id === selected && ids.includes(a.group))) does({ type: 'unselect' }); },
  });
  const { group_of, draw_group, can_write } = sets;
  const file = useShownFile({ project, input, media: expected, store, can_write });
  const { media, playing, frame } = file;
  // what's there, and where they write, isn't known yet: what people type waits (InputViewer.jsx)
  const is_settling = !!input && !!user?.is_logged && (store.isPending || sets.are_loading);
  // (not before we know what's there: the regions copied would be there twice)
  const can_draw = !!input && can_write && !is_settling && !store.isPending && media !== 'other' && (media !== 'image' || !!frame.size) && !(media === 'text' && playing?.lines?.length === 0);
  const draw_keys = useLabelKeys(project, draw_group);
  const about = useAboutInput({
    store, user: me, group: draw_group, label_keys: draw_keys, only: media === 'other', can_write: !!input && !!user?.is_logged && can_write && !is_settling,
    is_shown: a => sets.shown_ids.has(a.group), onUse: group => sets.used(group),
  });
  // The keys are for what's selected: its set's, not those of the one they write in. Something said of the file too, when it isn't what they say
  // of it there
  const its = is_external_id(selected) ? null : store.annotations.find(a => a.id === selected);
  const whole_selected = !!its && is_whole(its) && its !== about.mine && !about.turned_on && its.can_edit !== false && !!group_of(its.group)?.can_edit;
  const its_group = its && (whole_selected || !about.active) ? group_of(its.group) : null;
  const keys_group = its_group?.can_edit ? its_group : draw_group;
  const its_keys = useLabelKeys(project, keys_group);
  const label_keys = keys_group === draw_group ? draw_keys : its_keys;
  // Those of the set, for everyone: for who has its settings
  const declareLabels = labels => group_info.update(keys_group, { labels: clean_labels(labels) });
  // Whose each region is, or what it is. Labels on the keys each have a color; the others', from their name, may be the same as another's
  const color_by = usePrefsStore(state => state.annotationColorBy);
  const setColorBy = usePrefsStore(state => state.setAnnotationColorBy);
  const tool_setting = usePrefsStore(state => state.annotationTool);
  const rememberTool = usePrefsStore(state => state.setAnnotationTool);
  const tool_of = value => media === 'image' && IMAGE_TOOLS.includes(value) ? value : 'box';
  const tool = tool_of(tool_setting);
  const setTool = value => {
    rememberTool(value);
    if (drawing) store.say(drawing_words(active_label, value));
  };
  const drawing_words = (label, value = tool) => `Drawing${label ? ` ${label}` : ''}: ${how_to_draw(media, value)}`;
  // People press the label's key, then R to draw: they're drawing already, and go on. R again stops. => whether that was it
  const keepsDrawing = (value = tool) => {
    if (!drawing || !just_picked || value !== tool) return false;
    does({ type: 'drawing_said' });
    store.say(drawing_words(active_label));
    return true;
  };
  // Its key, before the image is there: like the image viewer's, the same again stops
  // (none: R, the last one)
  const takeTool = (value = tool) => {
    if (keepsDrawing(value)) return;
    if (drawing && value === tool) return setDrawing(false);
    setTool(value);
    if (!drawing) setDrawing(true);
  };
  const label_color = label => label ? LABEL_COLORS[draw_keys.keys.indexOf(label)] ?? labelColor(label) : null;
  const setDrawing = value => {
    does({ type: 'draw', on: value });
    if (value) about.setOn(false);
    // (the tool people just took: they start with it)
    if (value !== drawing) store.say(value ? drawing_words(null, tool_of(usePrefsStore.getState().annotationTool)) : 'Not drawing anymore');
  };

  const external = useExternalAnnotations(input, selected);

  const can_edit = a => a.can_edit !== false && !!group_of(a.group)?.can_edit && (media !== 'image' || !!frame.size);
  // (viewers may still say the temporary id of a region just saved)
  const find = id => store.annotations.find(a => a.id === saved_id(id));
  const editable = id => {
    const a = find(id);
    return !!a && can_edit(a);
  };

  // What the viewer shows and edits
  // Annotations without their size are in the input's: not placed when it's unknown (never in the preview's pixels)
  const fallback_size = frame.size;
  const placeable = a => is_whole(a) || !has_place(a) || media === 'video' || !!(a.image_width && a.image_height) || !!fallback_size;
  const ticks = usePicked(project);
  const color_of = a => a.color ?? ((color_by === 'label' && label_color(a.labels[0])) || sets.colors[a.group]);
  const qaboard_regions = store.annotations
    // (scripts may say anything of any file, e.g. lines of an image)
    .filter(a => (sets.shown_ids.has(a.group) || a.id === selected) && !is_whole(a) && has_lines(a) === (media === 'text') && placeable(a))
    .map(a => {
      const group = group_of(a.group);
      return {
        ...annotation_region(a, { color: color_of(a), fallback_size, editable: can_edit(a) }),
        ticked: ticks.has(a.id),
        // whose it is, when people point at it: like the layers of run viewers
        layer: group ? { label: group.name, owner: group.mine ? 'yours' : `by ${group_owner(group)}` } : undefined,
      };
    });
  const opened = useOpenedRegion({ input, media, came_for, annotations: store.annotations, regions: qaboard_regions, size: frame.size, selected, brought, drawing });
  const regions = [...(opened.region ? [opened.region] : []), ...qaboard_regions, ...external.regions];

  const annotation = store.annotations.find(a => a.id === selected) ?? null;

  // Selected by people. `type`: with what else
  const select = (id, type = 'select') => {
    does({ type, id, keeps_field: labeling?.id === id });
    // a region, or none: the keys are for the regions again
    about.setOn(false);
  };
  const editLabel = id => {
    if (editable(id)) select(id, 'edit_label');
  };

  // What viewers draw, in the input's pixels, and seconds. null: an outline that isn't one in the input's
  const region_fields = rect => {
    if (has_lines(rect)) return { type: 'lines', first_line: rect.first_line, last_line: rect.last_line, quote: rect.quote ?? null };
    const placed_there = has_place(rect) ? to_input_pixels(rect, same_aspect({ width: rect.imageWidth, height: rect.imageHeight }, frame.size) ? frame.size : null) : {};
    if (!placed_there) return null;
    const { image_width, image_height, ...box } = placed_there;
    return { ...box, ...(image_width && image_height ? { image_width, image_height } : {}), ...(has_time(rect) ? { start: rect.start, end: rect.end } : {}) };
  };
  // `label`: whether its label field opens. Not when people mark while it plays: they'd type in it. `label_key`: made with the key of a label,
  // that it has
  const create = (rect, { label: asked_label, label_key } = {}) => {
    const label = asked_label ?? !rect.playing;
    if (!draw_group) return null;
    if (media === 'image' && !frame.size) {
      toaster.show({ message: frame.problem ?? "The image isn't loaded yet.", intent: Intent.WARNING, timeout: 6000 });
      return null;
    }
    const fields = region_fields(rect);
    if (!fields) {
      store.say('Too small to outline: zoom in');
      return null;
    }
    sets.used(draw_group);
    const its_label = active_label ?? draw_keys.keys[label_key - 1];
    if (label_key && its_label) draw_keys.used([its_label]);
    const { id } = store.create({ group: draw_group.id, method: 'manual', ...fields, labels: its_label ? [its_label] : [] }, { hint: label || its_label ? '' : '. Enter to label it' });
    about.setOn(false);
    does({ type: 'drawn', id, opens: label && !its_label });
    return id;
  };
  // Without a pointer: a region in the middle of the image, to adjust with its fields or the arrows
  const addRectangle = () => {
    const size = frame.size;
    if (!size) return toaster.show({ message: frame.problem ?? "The image isn't loaded yet: its size is needed to add a region.", intent: Intent.WARNING, timeout: 4000 });
    create({ ...centeredShape(tool, size), imageWidth: size.width, imageHeight: size.height });
  };
  // A box as it is, for the set users draw into. `size`: its image's
  const copy_of = (a, size) => {
    const fields = copy_fields(a, group_of(a.group), draw_group);
    return { ...fields, image_width: fields.image_width ?? size?.width, image_height: fields.image_height ?? size?.height };
  };
  // Someone else's box, in the set users draw into
  const copy = a => {
    if (!draw_group || !(is_whole(a) ? about.can_write : can_draw)) return;
    sets.used(draw_group);
    const { id } = store.create(copy_of(a, frame.size), { quiet: true });
    store.say_made(id, `Copied to ${draw_group.name}`);
    select(id);
  };
  const update = (id, changes) => editable(id) ? store.update(id, changes) : null;

  // of those ticked, on any image: in the sets they can edit
  const can_change = ({ annotation: a }) => a.can_edit !== false && (group_of(a.group)?.can_edit ?? true);

  // -- Labels
  // `fields`: {labels, description?}. Only what changed is sent
  const label = (id, fields, { finishes = false } = {}) => {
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
  };
  // Those ticked on the input shown, that they can change: what the keys act on, rather than on what people don't see
  const ticked_here = ticks.picked.filter(pick => String(pick.input.id) === String(input?.id) && can_change(pick));
  // The keys 1-9, and a click on a label in the panel: of the regions ticked, of the one selected, else of the next ones. Twice the same is
  // the same: people press again when they aren't sure. `toggle`: a click on the label of the next ones stops it
  // `add`: next to the labels it has, or not anymore, rather than in their place
  const pickLabel = (main, { toggle = false, add = false } = {}) => {
    if (!main) return false;
    const of_file = () => {
      if (add) about.toggle(main);
      else about.replace(main);
      return true;
    };
    if (about.active && !whole_selected) return of_file();
    if (ticked_here.length > 0) {
      if (add) return false;
      does({ type: 'stop_labeling' });
      for (const id of new Set(ticked_here.map(pick => pick.annotation.group))) draw_keys.used_in(group_of(id), [main]);
      relabelMany(ticked_here, labels => with_main_label(labels, main));
      return true;
    }
    if (selected !== null && editable(selected) && selected !== drawn_labeled) {
      does({ type: 'stop_labeling' });
      const { labels } = find(selected);
      label(selected, { labels: !add ? with_main_label(labels, main) : labels.includes(main) ? labels.filter(l => l !== main) : [...labels, main] });
      return true;
    }
    // no lines are picked: of the file
    if (media === 'text' && about.can_write) return of_file();
    if (!can_draw || add) return false;
    const next = toggle && active_label === main ? null : main;
    does({ type: 'next_label', label: next });
    // the one just drawn has the label before: maybe it's that one they want to change
    const last = next && drawn_labeled !== null && find(drawn_labeled);
    store.say(next ? drawing_words(next) : 'The next regions have no label', undefined, {
      action: last && editable(last.id) && last.labels[0] !== next ? { text: 'The last one too', title: `Change the last region you drew, ${annotation_label(last) || 'without a label'}, to ${next}`, onClick: () => label(last.id, { labels: with_main_label(last.labels, next) }) } : null,
    });
    if (next) draw_keys.used([next]);
    return true;
  };

  // What the keys 1-9 are for: 'file', the one 'selected', the 'next' ones
  const keys_for = whole_selected ? 'selected' : about.active ? 'file' : selected !== null && selected !== drawn_labeled && editable(selected) ? 'selected' : media === 'text' ? 'file' : 'next';
  // N: of the file, or of what's selected
  const markNothing = () => whole_selected ? label(selected, { labels: [NOTHING_TO_MARK] }) : about.toggleNothing();

  // -- Copies: to another place, another input, or from the input before
  const plain_copy = a => copied_fields(a, can_edit(a) ? a.group : draw_group?.id);
  const duplicate = (id, rect) => {
    const a = find(id);
    if (!a || !can_draw) return null;
    const copied = can_edit(a) ? plain_copy(a) : copy_of(a, frame.size);
    const made = store.create({ ...copied, ...Object.fromEntries(REGION_FIELDS.filter(key => (rect?.[key] ?? null) !== null).map(key => [key, rect[key]])) });
    select(made.id);
    return made.id;
  };
  const copySelected = id => {
    const ticked = store.annotations.filter(a => ticks.has(a.id));
    const chosen = ticked.some(a => a.id === id) ? ticked : [find(id)].filter(Boolean);
    if (chosen.length === 0) return;
    useClipboard.setState({ items: chosen.map(plain_copy), from: input.id, pasted: 0, person });
    store.say(`Copied ${chosen.length > 1 ? plural_number(chosen.length, 'region') : annotation_label(chosen[0]) || 'the region'}: ${ctrl_key}+V pastes, on other inputs too`);
  };
  const put = (fields, more) => placed({ ...fields, group: draw_group.id }, { size: frame.size, playing, ...more });
  const paste = ({ time } = {}) => {
    const { items: copied, from, pasted, person: copied_by } = useClipboard.getState();
    const items = copied_by === person ? copied.filter(fields => fits_on(media, fields)) : [];
    if (items.length === 0 || !can_draw || !draw_group) return false;
    const here = String(from) === String(input.id);
    if (here) useClipboard.setState({ pasted: pasted + 1 });
    sets.used(draw_group);
    const ids = store.createMany(items.map(fields => put(fields, { shift: here ? pasted + 1 : 0, time: items.length === 1 ? time : undefined })), `Pasted ${plural_number(items.length, 'region')}`);
    select(ids.length === 1 ? ids[0] : null);
    return true;
  };
  const queryClient = useQueryClient();
  // The regions of another input, the one before, in the set drawn into: for a camera that doesn't move
  const copying = useRef(false);
  const copy_missing = async other => {
    await queryClient.fetchQuery(inputAnnotationsQuery(other.id, project));
    // with what isn't saved yet: people were just there
    const theirs = store.latest(other.id).filter(a => String(a.group) === String(draw_group.id) && fits_on(media, a));
    const here = store.latest();
    const missing = theirs.map(a => put(plain_copy(a))).filter(fields => !here.some(a => a.group === draw_group.id && same_region(a, fields)));
    if (missing.length === 0) return store.say(theirs.length ? 'It already has the regions of the previous input' : `The previous input has no regions in ${draw_group.name}`);
    store.createMany(missing, `Copied ${plural_number(missing.length, 'region')} from the previous input`);
  };
  const copyFrom = other => {
    if (!other || !can_draw || !draw_group || copying.current) return undefined;
    copying.current = true;
    return copy_missing(other)
      .catch(error => { toaster.show({ message: `Could not copy the regions of the previous input: ${errorMessage(error)}`, intent: Intent.WARNING, timeout: 8000 }); })
      .finally(() => { copying.current = false; });
  };
  // -- Those ticked, on any image
  const copyMany = async picks => {
    sets.used(draw_group);
    await store.copyMany(picks, draw_group, pick => copy_of(pick.annotation, pick.frame));
  };
  const relabelMany = (picks, labels_of) => store.relabelMany(picks, a => labels_of(a.labels));
  const removeMany = async picks => {
    if (picks.some(pick => pick.annotation.id === selected)) does({ type: 'unselect' });
    ticks.remove((await store.removeMany(picks)).map(pick => pick.annotation.id));
  };
  // What's ticked on the input shown goes together
  const removeTicked = () => {
    if (ticked_here.length === 0) return false;
    removeMany(ticked_here);
    return true;
  };
  const remove = id => {
    if (ticks.has(id) && removeTicked()) return null;
    if (!editable(id)) return null;
    if (selected === id) does({ type: 'unselect' });
    return store.remove(id);
  };

  // Ticked with others, to do something with them together: once it's saved, and where it is in the image is known
  const can_tick = a => !!user?.is_logged && !!a && is_saved_id(a.id) && (!has_box(a) || !!(a.image_width || frame.size));
  // those that can be, and aren't yet
  const tick = annotations => ticks.add(annotations.filter(a => can_tick(a) && !ticks.has(a.id)).map(a => ({ input, annotation: a, frame: frame.size, set_name: group_of(a.group)?.name })));
  const toggleTick = id => ticks.has(id) ? ticks.remove([id]) : tick([find(id)]);

  return {
    project,
    input,
    user,
    // QA-Board's sets, and the one they write in
    ...sets,
    copy,
    group_info,
    // the annotations: about regions, and what's said of the whole input apart
    annotations: store.annotations,
    about,
    noun: is_folder ? 'folder' : 'file',
    is_settling,
    // the digits aren't what they'll be: their labels, and whether there's an image to draw on
    is_waiting: is_settling || draw_keys.isPending || its_keys.isPending || (media === 'image' && can_write && !frame.size && !frame.problem),
    takeTool,
    // of a text, once it's shown: {lines, truncated}
    text: media === 'text' ? playing : null,
    // how many: not those of archived sets, unless they show
    count: store.annotations.filter(a => sets.shown_ids.has(a.group) || !group_of(a.group)?.archived).length,
    isPending: store.isPending,
    error: store.error,
    refetch: store.refetch,
    external: external.sources,
    external_selected: external.selected,
    annotation,
    // the same before and after the region selected gets its id: its fields keep what's typed, and the focus
    selected_key: Object.keys(store.ids).find(id => store.ids[id] === selected) ?? selected,
    selected,
    // the arrows move it, Delete deletes it: only then do they not go to the viewer's other uses
    selected_editable: !is_external_id(selected) && selected !== null && editable(selected),
    setSelected: id => select(id),
    media,
    playing,
    fit_time: times => fit_time(playing, times),
    // pointed at, in the list or the viewer
    hovered,
    setHovered,
    // shows it large, or plays it from its start
    focusOn: id => select(id, 'show'),
    brought: brought !== null && brought === selected,
    keepsDrawing,
    // labels
    label_keys,
    // of the set they write in: for what they say of the file
    file_keys: draw_keys,
    keys_group,
    keys_for,
    whole_selected,
    markNothing,
    declareLabels,
    active_label,
    pickLabel,
    label,
    // people see which label is which: `color_of(label)`, by label or by set
    color_by,
    setColorBy,
    label_color,
    labeling,
    // just drawn with the label of a key, while they go on: nothing shows next to it, that would be in the way of the next one
    quiet: drawing && drawn_labeled !== null && drawn_labeled === selected,
    removeTicked,
    editLabel,
    stopLabeling: () => does({ type: 'stop_labeling' }),
    copyFrom,
    // what was just done, and whether it's saved
    said: store.said,
    say: store.say,
    saving: store.saving,
    undoLast: store.undoLast,
    redoLast: store.redoLast,
    drawing,
    setDrawing,
    // a start was marked, and waits for its end: Esc forgets it
    marking: doing.starts,
    tool,
    can_draw,
    create,
    addRectangle,
    update,
    remove,
    ticks,
    can_tick,
    tick,
    toggleTick,
    can_change,
    copyMany,
    relabelMany,
    removeMany,
    image_size: file.image_size,
    // the input's size annotations are in ({width, height}, null when unknown), why it's unknown, and the image shown
    frame: frame.size,
    frame_problem: frame.problem,
    preview: file.preview,
    rendered: file.rendered,
    setPicture: file.setPicture,
    // An outline being drawn is kept, if it can be: before people go to another input, or close the viewer
    finishDrawing: () => drawing_ref.current?.finish(),
    unplaced: store.annotations.filter(a => !placeable(a)).length,
    // Esc is for the viewer (stop drawing, unselect) or the dialog, not to close the Inputs viewer
    captures_escape: doing.starts || about.turned_on || (drawing && can_draw) || selected !== null || sets.dialog !== null,
    // the one people came for, while it stands out
    spotlit: opened.spotlit,
    // the one people opened, whatever they selected since
    spot_id: opened.id,
    // the viewers' props
    viewer: {
      editableRegions: regions,
      selectedRegion: selected,
      onRegionSelect: id => select(id),
      // the other viewers point at it
      ...(media === 'image' ? { hoveredRegion: hovered, spotlightRegion: opened.spotlit } : { hoveredRegion: hovered ?? opened.spotlit }),
      onRegionHover: setHovered,
      drawing: drawing && can_draw,
      // people go on drawing until they stop
      keepDrawing: true,
      onDrawingChange: setDrawing,
      ...(media === 'image' ? { drawingRef: drawing_ref, regionTools: IMAGE_TOOLS, regionTool: tool, onRegionToolChange: setTool } : {}),
      drawingLabel: active_label ? { text: active_label, color: (color_by === 'label' && label_color(active_label)) || sets.colors[draw_group?.id] } : null,
      onRegionCreate: can_draw ? create : undefined,
      onRegionChange: (id, changes) => update(id, Object.fromEntries([...REGION_FIELDS, 'quote'].filter(key => key in changes).map(key => [key, changes[key]]))),
      onRegionDelete: id => remove(id),
      onRegionDuplicate: can_draw ? duplicate : undefined,
      onRegionCopy: copySelected,
      onRegionPaste: paste,
      onRegionToggle: user?.is_logged ? toggleTick : undefined,
      onRegionEdit: editLabel,
      onRegionLabelKey: digit => pickLabel(label_keys.keys[digit - 1]),
      canUndo: store.can_undo,
      canRedo: store.can_redo,
      onUndo: store.undoLast,
      onRedo: store.redoLast,
      focusRegion: opened.focus ?? focus,
      ...(media === 'image' ? { onImageSize: file.setImageSize } : { onImageSize: file.setImageSize, onMedia: file.setPlaying, onMarkingChange: waits => does({ type: 'start', waits }), pageKeys: true }),
      ...(media === 'text' ? { onLinesPicked: () => about.setOn(false) } : {}),
    },
  };
};
