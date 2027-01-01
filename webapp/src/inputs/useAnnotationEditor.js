// The annotations of the input shown in the Inputs viewer: what the image, audio and video viewers edit (editableRegions and its
// callbacks: the contract is docs/design/annotations-editor.md) and what the Annotations panel lists, in one place.
// - QA-Board's sets ("groups" here, like the image viewer's) first: editable when users write in the set, else read-only
// - then the site's external sources (backend/annotations.py), read-only, like in run viewers (regionProviders.js)
// Region ids: QA-Board annotations keep theirs (a number, or "new-N" while being saved), external ones are "ext:<source>:<id>".
import { useEffect, useRef, useState } from "react";
import { create as createStore } from "zustand";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Intent } from "@blueprintjs/core";

import { useSiteConfig, useUser } from "../hooks/server";
import { usePerson } from "../hooks/person";
import { usePrefsStore } from "../stores/prefs";
import { toaster } from "../toaster";
import { errorMessage } from "../api/http";
import { ref } from "../publicIds";
import { centeredShape, placeShape } from "../image-viewer/regionEditing";
import { shapeOf } from "../image-viewer/shapes";
import { annotationProvider, isGroupShown, set_color } from "../viewers/images/regionProviders";
import { regionsQuery } from "../viewers/images/regionSearch";
import { useAnnotationGroups, useInputAnnotations } from "./useAnnotations";
import { usePicked } from "./picked";
import { LABEL_COLORS, labelColor } from "../viewers/media/media";
import { plural_number } from "../utils/plural";
import { ctrl_key } from "../utils/keyNames";
import { useLabelKeys, with_main_label, without_nothing } from "./labelKeys";
import { useAboutInput } from "./useAboutInput";
import { file_kind, thumbnail_url } from "./api";
import {
  annotation_region, copy_fields, default_draw_group, drawable_groups, input_size, is_group_visible, visibility_key, listed_groups, is_own_group, own_group, to_input_pixels, same_aspect,
  group_owner, OWN_GROUP, inputAnnotationsQuery, lastSetsQuery,
  annotation_label, clean_labels, has_box, has_lines, has_place, has_time, is_point, is_polygon, is_saved_id, is_whole, NOTHING_TO_MARK, REGION_FIELDS, same_region, type_of,
} from "./annotations";
import { note_annotated_from } from "./annotatedFrom";
import { names_set } from "./annotationsPage/browse";

// The frame annotations are drawn and edited in: the input's own pixels, as shown (EXIF applied).
// - `known`: the input's size the server recorded (it decoded it, or read its header), else null
// - `shown`: the size of the image the viewer shows, `preview`: whether it's the server's preview (1024 px at most)
//   rather than the file itself (null: not known yet), `rendered`: whether an image server made it from a format only it
//   reads, like a raw. It may be smaller, e.g. a pixel per color filter pattern, turned or cropped
// {size, problem}: `size` the input's ({width, height}), null when unknown: then nothing is drawn or moved, and
// `problem` says why. The preview's pixels are never taken for the input's: rectangles would be saved in the wrong frame.
export const annotation_frame = ({ known, shown, preview, rendered = false }) => {
  if (known) {
    if (preview && shown && !same_aspect(shown, known))
      return { size: null, problem: `The preview (${shown.width}×${shown.height}) isn't shaped like the input (${known.width}×${known.height}): regions can't be placed on it.` };
    if (rendered && shown && !same_aspect(shown, known))
      return { size: null, problem: `The image server shows ${shown.width}×${shown.height}, which isn't shaped like the input (${known.width}×${known.height}): regions can't be placed on it.` };
    return { size: known, problem: null };
  }
  // the file itself, or all we know of it: its size is the input's
  if (preview === false && shown) return { size: shown, problem: null };
  if (preview) return { size: null, problem: "The input's size isn't known yet (the server records it when it decodes the file): annotations can't be drawn on its preview." };
  return { size: null, problem: null };
};

const unknown_picture = { preview: null, rendered: false, nothing: false };

// What QA-Board's groups are called in the preferences that remember which groups users see (shared with run viewers)
export const QABOARD_SOURCE = 'qaboard';

export const external_id = (source, id) => `ext:${source}:${id}`;
export const is_external_id = id => typeof id === 'string' && id.startsWith('ext:');

// The run-like context the external sources' providers expect (regionProviders.js)
const input_context = input => ({
  output_new: {
    test_input_database: input?.database,
    test_input_path: input?.path,
    test_input_metadata: input?.metadata ?? {},
    deleted: false,
  },
});

// What Ctrl+C copied, for Ctrl+V on this input or another: {items: [the fields to create], from: the input's id, pasted: how many times there,
// person: who did, the next one to sign in doesn't paste it}
const useClipboard = createStore()(() => ({ items: [], from: null, pasted: 0, person: '' }));

// a field opened again is another one: it doesn't keep what was typed in the one before
let opened = 0;
const next_key = () => ++opened;

// What people draw on images. Videos and sounds have boxes and times
const IMAGE_TOOLS = ['box', 'outline', 'point'];
const HOW = { box: 'drag on the image', outline: 'click each corner, or draw around it', point: 'click where it is' };
// what to do, on this kind of file
export const how_to_draw = (media, tool = 'box') => ({ audio: 'drag on the waveform', video: 'drag on the picture, or on the track for a time' })[media] ?? HOW[tool];
// of a side of the image: smaller, a region opened is zoomed on
const SMALL = 0.2;
// what only images have
const is_shape = region => is_polygon(region) || is_point(region);

// `media`: 'image', 'video', 'audio' or 'text', whose viewers differ in what a region is (a box, a time, or both, lines), or 'other': no regions,
// only what's said of the whole input (useAboutInput.js). `came_for`: the annotation people opened, if they opened one (its public id or its integer one)
export const useAnnotationEditor = ({ project, input, media: expected = 'image', is_folder = false, came_for = null }) => {
  const user = useUser(), person = usePerson();
  const { annotation_sources } = useSiteConfig();
  const [selected_id, setSelected] = useState(null);
  // (ids people selected, labeled... may be the temporary one of a region saved since: `saved_id`)
  // stays on from input to input
  const [drawing, setDrawingState] = useState(false);
  // the label of the next regions, picked with its key: they're drawn with it
  const [active_label, setActiveLabel] = useState(null);
  // its key was the last thing: it started the drawing, that R after it doesn't stop
  const [just_picked, setJustPicked] = useState(false);
  // the last one drawn with it: the keys then change the next region's label, not its own, until people select it
  const [drawn_labeled_id, setDrawnLabeled] = useState(null);
  // the region whose label field is open next to it: {id, key}
  const [labeling_field, setLabeling] = useState(null);
  const [hovered_id, setHovered] = useState(null);
  // {id}: shown large, or played from its start. A new object each time
  const [focus, setFocus] = useState(null);
  // the image the viewer shows: its size, and whether it's the server's preview or an image server's (InputPicture says it)
  const [image_size, setImageSize] = useState(null);
  const [{ preview, rendered, nothing }, setPicture] = useState(unknown_picture);
  // a format that neither browsers nor the server show: nothing to draw on
  const media = expected === 'image' && nothing ? 'other' : expected;
  // of a sound or a video, once its viewer knows it: { duration, snap(time), frameAt(time) }
  const [playing, setPlaying] = useState(null);
  // the image viewer's
  const drawing_ref = useRef(null);
  // a start was marked, and waits for its end: Esc is for it
  const [marking, setMarking] = useState(false);
  // 'new-group' while the dialog shows
  const [dialog, setDialog] = useState(null);
  // the set drawn into last: here, else in another project. It follows people to their other browsers
  const drawn_into = usePrefsStore(state => state.annotationDrawInto);
  const rememberGroup = usePrefsStore(state => state.setAnnotationDrawInto);
  // the annotation people were brought to: they didn't select it
  const [brought, setBrought] = useState(null);
  // another input: nothing selected. Those who were drawing still are
  const [shown_input, setShownInput] = useState(input?.id);
  if (shown_input !== input?.id) {
    setShownInput(input?.id);
    setSelected(null);
    setLabeling(null);
    setHovered(null);
    setImageSize(null);
    setPicture(unknown_picture);
    setPlaying(null);
    setMarking(false);
    setJustPicked(false);
    setBrought(null);
  }

  const group_info = useAnnotationGroups(project);
  const me = user?.is_logged ? { id: user.user_id, user_name: user.user_name, full_name: user.full_name } : null;
  // Where they wrote last, if they did. Else theirs with annotations here, or on this kind of file: not one for sounds on a text
  const chose = !!(drawn_into?.[project] ?? drawn_into?.['']);
  const last_sets = useQuery({ ...lastSetsQuery(user?.user_public_id ?? me?.id, project, file_kind), enabled: !!me && !!project && !!input && !chose });
  const kind = file_kind(input?.path);
  const draw_before = (here, all = here) => [
    drawn_into?.[project], drawn_into?.[''],
    ...here.filter(group => group.mine).map(group => group.id),
    ...(last_sets.data ?? []).filter(last => last.kind === kind && all.some(group => group.mine && group.id === last.set_id)).map(last => last.set_id),
  ];
  const store = useInputAnnotations(project, input?.id, {
    user: me,
    own_set_name: group_info.own_set_name,
    set_of: a => group_of(a.group),
    next_set: groups => default_draw_group(groups, draw_before(groups), group_info.own_set_name) ?? own_group(group_info.own_set_name, me),
    onSaved: (temporary, saved, made) => {
      note_annotated_from(me?.id, project, { id: saved.group, public_id: saved.set_public_id });
      if (!made) return;
      draw_keys.move(made);
      // unless they picked another one meanwhile
      if (usePrefsStore.getState().annotationDrawInto?.[project] === drawn_into?.[project]) pickGroup(made.id);
    },
  });
  const saved_id = id => store.ids[id] ?? id;
  const labeling = labeling_field && { ...labeling_field, id: saved_id(labeling_field.id) };
  const hovered = saved_id(hovered_id);
  const drawn_labeled = saved_id(drawn_labeled_id);
  const now_selected = saved_id(selected_id);
  // a box that isn't there anymore (undone, deleted by someone else) isn't selected
  const selected = is_external_id(now_selected) || store.annotations.some(a => a.id === now_selected) ? now_selected : null;

  // QA-Board's groups: the input's (with their counts), and the others users can draw into
  const own = own_group(group_info.own_set_name, me);
  const known_groups = [...store.groups, ...group_info.groups.filter(g => !store.groups.some(s => s.id === g.id))];
  // theirs by default, that the first box makes
  const new_group = group_info.isPending || known_groups.some(g => is_own_group(g, own?.name)) ? null : own;
  const all_groups = new_group ? [...known_groups, new_group] : known_groups;
  const colors = Object.fromEntries(all_groups.map(group => [group.id, set_color(group)]));
  // the one that isn't made yet, once there's a box in it
  const listed = listed_groups(all_groups, store.annotations).filter(group => group.id !== OWN_GROUP || group.shown_count > 0).map(group => ({ ...group, shown_color: colors[group.id] }));
  const choices = usePrefsStore(state => state.annotationGroups?.[QABOARD_SOURCE]);
  const setChoices = usePrefsStore(state => state.setAnnotationGroups);
  const visible = group => is_group_visible(group, choices);
  const setVisible = (group, shown) => {
    const key = visibility_key(group);
    setChoices(QABOARD_SOURCE, { [key]: shown });
    // a hidden group's annotation isn't selected anymore
    if (!shown && store.annotations.some(a => a.id === selected && a.group === group.id)) setSelected(null);
  };
  const setAllVisible = (groups, shown) => {
    setChoices(QABOARD_SOURCE, Object.fromEntries(groups.map(group => [visibility_key(group), shown])));
    if (!shown && store.annotations.some(a => a.id === selected && groups.some(group => group.id === a.group))) setSelected(null);
  };
  const group_of = id => listed.find(group => group.id === id) ?? all_groups.find(group => group.id === id) ?? null;
  const shown_groups = new Set(listed.filter(visible).map(group => group.id));

  // Drawing into: the group picked (remembered for the project), else one of the user's, else the one their first box makes
  const drawable = drawable_groups(all_groups);
  const can_create_groups = !!group_info.can_create && !!user?.is_logged;
  const draw_group = default_draw_group(all_groups, draw_before(store.groups, all_groups), own?.name) ?? new_group;
  const known = store.image_size ?? input_size(input);
  // the frame of the annotations: the input's pixels, or null when they're unknown (on a preview)
  // sounds have no frame; a video's is the one it plays in, which the viewer knows
  const frame = annotation_frame({ known, shown: image_size, preview: media === 'image' ? preview : null, rendered: media === 'image' && rendered });
  const can_write = !!draw_group || can_create_groups;
  // what's there, and where they write, isn't known yet: what people type waits (InputViewer.jsx)
  const is_settling = !!input && !!user?.is_logged && (store.isPending || group_info.isPending || last_sets.isLoading);
  // (not before we know what's there: the regions copied would be there twice)
  const can_draw = !!input && can_write && !is_settling && !store.isPending && media !== 'other' && (media !== 'image' || !!frame.size) && !(media === 'text' && playing?.lines?.length === 0);
  const draw_keys = useLabelKeys(project, draw_group);
  const about = useAboutInput({
    store, user: me, group: draw_group, label_keys: draw_keys, only: media === 'other', can_write: !!input && !!user?.is_logged && can_write && !is_settling,
    is_shown: a => shown_groups.has(a.group), onUse: group => remember_used(group),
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
    setJustPicked(false);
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
  // The server learns the size of a file browsers can't decode (a raw, a TIFF) when it makes the preview: often after
  // it said it doesn't know it, as both are asked for together. Asked again once the image shows.
  const { refetch, isPending } = store;
  const learns_size = !!input && media === 'image' && (preview === true || rendered) && !!image_size && !isPending && !known && can_write;
  const preview_url = learns_size ? thumbnail_url(project, input, 1024) : null;
  useEffect(() => {
    if (!preview_url) return undefined;
    let alive = true;
    (async () => {
      const { data } = await refetch();
      if (!alive || data?.image_width) return;
      // the preview came from the browser's cache, from before the server recorded sizes: the server looks at the file
      await fetch(preview_url, { cache: 'no-cache' });
      if (alive) await refetch();
    })().catch(() => {});  // the panel says that the size isn't known
    return () => { alive = false; };
    // oxlint-disable-next-line react/exhaustive-deps -- once per preview shown
  }, [preview_url]);
  function pickGroup(value) {
    const group = all_groups.find(g => String(g.id) === String(value)) ?? null;
    rememberGroup(project, ref(group) ?? value);
    if (group && !visible(group)) setVisible(group, true);
  }
  // Draws into a set they can edit that the project doesn't list yet
  const drawInto = group => {
    group_info.add(group);
    pickGroup(group.id);
  };
  // A set they archived, whose name they want again
  const bringBack = async group => drawInto(await group_info.update(group, { archived: false }));
  // Who sees a set and who edits it (`fields`: {visibility} or {editors}). Told first when others annotated in it, and
  // wouldn't see it anymore. The set that isn't made yet is made, as asked.
  const queryClient = useQueryClient();
  const share = async (group, fields, { told = false } = {}) => {
    if (group.id === OWN_GROUP) {
      const made = await group_info.create({ name: group.name, visibility: 'everyone', ...fields });
      return pickGroup(made.id);
    }
    const narrow = told ? null : await group_info.hides_from_others(group, fields);
    if (narrow) return setDialog({ narrow, fields });
    await group_info.update(group, fields);
  };
  const share_or_say = (...args) => share(...args).catch(error => {
    toaster.show({ message: errorMessage(error), intent: Intent.WARNING, timeout: 10000 });
  });
  const setDrawing = value => {
    setDrawingState(value);
    if (value) about.setOn(false);
    // (the tool people just took: they start with it)
    if (value !== drawing) store.say(value ? drawing_words(null, tool_of(usePrefsStore.getState().annotationTool)) : 'Not drawing anymore');
    setJustPicked(false);
    if (value) return;
    setActiveLabel(null);
    setDrawnLabeled(null);
  };

  // The site's external sources, read-only: the same queries as run viewers, so they share their cache
  const context = input_context(input);
  const providers = (annotation_sources ?? []).map(annotationProvider).filter(provider => !!input && provider.available(context));
  const found = useQueries({ queries: providers.map(provider => ({ ...regionsQuery(provider, context, 'high'), enabled: !!input })) });
  const external_choices = usePrefsStore(state => state.annotationGroups);
  const external = providers.map((provider, i) => {
    const { data, error, isPending } = found[i];
    const shown = new Set((data?.groups ?? []).filter(group => isGroupShown(group, external_choices?.[provider.source])).map(group => group.id));
    return {
      provider,
      source: provider.source,
      label: provider.label,
      group_noun: provider.group_noun,
      groups: data?.groups ?? [],
      regions: (data?.regions ?? []).map(region => ({ ...region, color: region.color ?? data.groups.find(group => group.id === region.group)?.color, id: external_id(provider.source, region.id), source_id: region.id })),
      shown,
      loading: isPending,
      error,
    };
  });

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
  const color_of = a => a.color ?? ((color_by === 'label' && label_color(a.labels[0])) || colors[a.group]);
  const qaboard_regions = store.annotations
    // (scripts may say anything of any file, e.g. lines of an image)
    .filter(a => (shown_groups.has(a.group) || a.id === selected) && !is_whole(a) && has_lines(a) === (media === 'text') && placeable(a))
    .map(a => {
      const group = group_of(a.group);
      return {
        ...annotation_region(a, { color: color_of(a), fallback_size, editable: can_edit(a) }),
        ticked: ticks.has(a.id),
        // whose it is, when people point at it: like the layers of run viewers
        layer: group ? { label: group.name, owner: group.mine ? 'yours' : `by ${group_owner(group)}` } : undefined,
      };
    });
  const external_regions = external.flatMap(source => source.regions
    .filter(region => source.shown.has(region.group))
    .map(region => ({ ...region, readOnly: true, label: region.label ?? source.label, layer: { label: source.groups.find(group => group.id === region.group)?.label ?? source.label, owner: source.label } })));
  // Opened as a region of its image, e.g. from a collection, that has it as it was then
  const opened = input?.region && (has_place(input.region) || has_time(input.region) || has_lines(input.region)) ? input.region : null;
  const opened_annotation = opened && qaboard_regions.find(region => (region.id === opened.annotation?.id || same_region(region, opened)) && same_region(region, opened));
  const opened_size = opened && (opened.image_width ? { width: opened.image_width, height: opened.image_height } : fallback_size);
  const opened_region = media === 'image' && opened && !has_time(opened) && has_place(opened) && !opened_annotation && opened_size && {
    ...shapeOf(opened), id: 'opened', imageWidth: opened_size.width, imageHeight: opened_size.height, label: opened.annotation ? annotation_label(opened.annotation) : undefined, readOnly: true, passive: true,
  };
  // What people came for stands out, until they draw or select another one
  const came_id = came_for ? store.annotations.find(a => names_set(String(came_for), a))?.id : null;
  // (one they selected themselves doesn't: the address names it too)
  const spot_id = (selected === null || brought === selected ? came_id : null) ?? opened_annotation?.id ?? opened_region?.id ?? null;
  const spotlit = spot_id !== null && !drawing && (selected === null || selected === spot_id) ? spot_id : null;
  // ...in view: large enough to be seen, if it's small. The gallery's are already (focusOn)
  const opened_shape = opened_annotation ?? opened_region;
  const opened_frame = opened_shape?.imageWidth ? { width: opened_shape.imageWidth, height: opened_shape.imageHeight } : opened_size;
  const reveal = !!opened_shape && !!opened_frame && Math.max((opened_shape.w ?? 0) / opened_frame.width, (opened_shape.h ?? 0) / opened_frame.height) >= SMALL;
  const opened_id = opened_shape?.id ?? null;
  // (sounds and videos would play)
  const plays = media === 'audio' || media === 'video';
  // another region of the same image can have the same id
  const opened_key = opened_id === null || plays ? null : [input.id, opened_id, opened.x, opened.y, opened.w, opened.h, opened.first_line, reveal].join();
  const [opened_focus, setOpenedFocus] = useState(null);
  if ((opened_focus?.key ?? null) !== opened_key) setOpenedFocus(opened_key === null ? null : { id: opened_id, reveal, key: opened_key });
  const regions = [...(opened_region ? [opened_region] : []), ...qaboard_regions, ...external_regions];

  const annotation = !is_external_id(selected) ? store.annotations.find(a => a.id === selected) ?? null : null;
  const external_selected = is_external_id(selected) ? (() => {
    for (const source of external) {
      const region = source.regions.find(r => r.id === selected);
      if (region) return { source, region, group: source.groups.find(g => g.id === region.group) ?? null };
    }
    return null;
  })() : null;

  // Selected by people: its label field is closed, and the keys are for it
  const select = id => {
    setSelected(id);
    setBrought(null);
    setLabeling(current => current && saved_id(current.id) === id ? current : null);
    setDrawnLabeled(null);
    // a region, or none: the keys are for the regions again
    about.setOn(false);
  };
  const editLabel = id => {
    if (!editable(id)) return;
    select(id);
    setLabeling({ id, key: next_key() });
  };

  // drawn into without being picked: it's the last one too. The set the first box makes: once it's made (onSaved)
  const remember_used = group => {
    if (group.id !== OWN_GROUP && drawn_into?.[project] !== String(ref(group))) rememberGroup(project, ref(group));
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
    setJustPicked(false);
    remember_used(draw_group);
    const its_label = active_label ?? draw_keys.keys[label_key - 1];
    if (label_key && its_label) draw_keys.used([its_label]);
    const { id } = store.create({ group: draw_group.id, method: 'manual', ...fields, labels: its_label ? [its_label] : [] }, { hint: label || its_label ? '' : '. Enter to label it' });
    about.setOn(false);
    setSelected(id);
    setDrawnLabeled(active_label ? id : null);
    setLabeling(label && !its_label ? { id, key: next_key(), drawn: true } : null);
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
    remember_used(draw_group);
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
      setLabeling(null);
      for (const id of new Set(ticked_here.map(pick => pick.annotation.group))) draw_keys.used_in(group_of(id), [main]);
      relabelMany(ticked_here, labels => with_main_label(labels, main));
      return true;
    }
    if (selected !== null && editable(selected) && selected !== drawn_labeled) {
      setLabeling(null);
      const { labels } = find(selected);
      label(selected, { labels: !add ? with_main_label(labels, main) : labels.includes(main) ? labels.filter(l => l !== main) : [...labels, main] });
      return true;
    }
    // no lines are picked: of the file
    if (media === 'text' && about.can_write) return of_file();
    if (!can_draw || add) return false;
    const next = toggle && active_label === main ? null : main;
    setActiveLabel(next);
    // the one just drawn has the label before: maybe it's that one they want to change
    const last = next && drawn_labeled !== null && find(drawn_labeled);
    store.say(next ? drawing_words(next) : 'The next regions have no label', undefined, {
      action: last && editable(last.id) && last.labels[0] !== next ? { text: 'The last one too', title: `Change the last region you drew, ${annotation_label(last) || 'without a label'}, to ${next}`, onClick: () => label(last.id, { labels: with_main_label(last.labels, next) }) } : null,
    });
    if (next) {
      draw_keys.used([next]);
      setDrawingState(true);
      setJustPicked(true);
    }
    return true;
  };

  // What the keys 1-9 are for: 'file', the one 'selected', the 'next' ones
  const keys_for = whole_selected ? 'selected' : about.active ? 'file' : selected !== null && selected !== drawn_labeled && editable(selected) ? 'selected' : media === 'text' ? 'file' : 'next';
  // N: of the file, or of what's selected
  const markNothing = () => whole_selected ? label(selected, { labels: [NOTHING_TO_MARK] }) : about.toggleNothing();

  // -- Copies: to another place, another input, or from the input before
  const plain_copy = a => ({
    group: can_edit(a) ? a.group : draw_group?.id, method: 'manual', type: type_of(a), labels: a.labels, description: a.description, color: a.color,
    ...Object.fromEntries([...REGION_FIELDS, 'image_width', 'image_height'].filter(key => a[key] !== null && a[key] !== undefined).map(key => [key, a[key]])),
  });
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
  // A time in the file, on its frames
  const fit_time = ({ start, end }) => {
    if (!playing) return { start, end };
    const fit = time => playing.snap(Math.max(0, Math.min(time, playing.duration)));
    return { start: fit(start), end: fit(end) };
  };
  // Where a copy goes on this input: at the same place, inside it. On the input it's from, a bit further, to see it
  const placed = (fields, { shift = 0, time } = {}) => {
    const size = frame.size ?? (fields.image_width ? { width: fields.image_width, height: fields.image_height } : null);
    // at another time of a video, it's at the same place: people follow an object
    const elsewhere = has_time(fields) && Number.isFinite(time) && time !== fields.start;
    const step = size && !elsewhere ? Math.max(4, Math.round(Math.max(size.width, size.height) / 60)) * shift : 0;
    const length = fields.end - fields.start;
    const start = Number.isFinite(time) ? time : fields.start;
    return {
      ...fields,
      ...(has_place(fields) ? { ...placeShape(shapeOf(fields), step, step, size), image_width: size?.width, image_height: size?.height } : {}),
      ...(has_time(fields) ? fit_time({ start: playing ? Math.max(0, Math.min(start, playing.duration - length)) : start, end: start + length }) : {}),
    };
  };
  // a box is for a picture, a time for what plays
  const fits = fields => is_whole(fields) || has_lines(fields) || ['text', 'other'].includes(media) ? false : media === 'audio' ? has_time(fields) && !has_place(fields) : media === 'image' ? has_place(fields) && !has_time(fields) : !is_shape(fields);
  const paste = ({ time } = {}) => {
    const { items: copied, from, pasted, person: copied_by } = useClipboard.getState();
    const items = copied_by === person ? copied.filter(fits) : [];
    if (items.length === 0 || !can_draw || !draw_group) return false;
    const here = String(from) === String(input.id);
    if (here) useClipboard.setState({ pasted: pasted + 1 });
    remember_used(draw_group);
    const ids = store.createMany(items.map(fields => placed({ ...fields, group: draw_group.id }, { shift: here ? pasted + 1 : 0, time: items.length === 1 ? time : undefined })), `Pasted ${plural_number(items.length, 'region')}`);
    select(ids.length === 1 ? ids[0] : null);
    return true;
  };
  // The regions of another input, the one before, in the set drawn into: for a camera that doesn't move
  const copying = useRef(false);
  const copy_missing = async other => {
    await queryClient.fetchQuery(inputAnnotationsQuery(other.id, project));
    // with what isn't saved yet: people were just there
    const theirs = store.latest(other.id).filter(a => String(a.group) === String(draw_group.id) && fits(plain_copy(a)));
    const here = store.latest();
    const missing = theirs.map(a => placed({ ...plain_copy(a), group: draw_group.id })).filter(fields => !here.some(a => a.group === draw_group.id && same_region(a, fields)));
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
    remember_used(draw_group);
    await store.copyMany(picks, draw_group, pick => copy_of(pick.annotation, pick.frame));
  };
  const relabelMany = (picks, labels_of) => store.relabelMany(picks, a => labels_of(a.labels));
  const removeMany = async picks => {
    if (picks.some(pick => pick.annotation.id === selected)) setSelected(null);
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
    if (selected === id) setSelected(null);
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
    // QA-Board's groups
    // (the one they draw into first: it doesn't move when it gets its first region)
    groups: [...listed.filter(group => group.id === draw_group?.id), ...listed.filter(group => group.id !== draw_group?.id)],
    group_of,
    visible,
    setVisible,
    setAllVisible,
    drawable,
    draw_group,
    pickGroup,
    drawInto,
    bringBack,
    share: share_or_say,
    copy,
    can_create_groups,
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
    count: store.annotations.filter(a => shown_groups.has(a.group) || !group_of(a.group)?.archived).length,
    isPending: store.isPending,
    error: store.error,
    refetch: store.refetch,
    external,
    annotation,
    external_selected,
    // the same before and after the region selected gets its id: its fields keep what's typed, and the focus
    selected_key: Object.keys(store.ids).find(id => store.ids[id] === selected) ?? selected,
    selected,
    // the arrows move it, Delete deletes it: only then do they not go to the viewer's other uses
    selected_editable: !is_external_id(selected) && selected !== null && editable(selected),
    setSelected: select,
    media,
    playing,
    fit_time,
    // pointed at, in the list or the viewer
    hovered,
    setHovered,
    // shows it large, or plays it from its start
    focusOn: id => { select(id); setBrought(id); setFocus({ id }); },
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
    stopLabeling: () => setLabeling(null),
    copyFrom,
    // what was just done, and whether it's saved
    said: store.said,
    say: store.say,
    saving: store.saving,
    undoLast: store.undoLast,
    redoLast: store.redoLast,
    drawing,
    setDrawing,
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
    image_size,
    // the input's size annotations are in ({width, height}, null when unknown), why it's unknown, and the image shown
    frame: frame.size,
    frame_problem: frame.problem,
    preview,
    rendered,
    setPicture,
    // An outline being drawn is kept, if it can be: before people go to another input, or close the viewer
    finishDrawing: () => drawing_ref.current?.finish(),
    unplaced: store.annotations.filter(a => !placeable(a)).length,
    dialog,
    setDialog,
    // Esc is for the viewer (stop drawing, unselect) or the dialog, not to close the Inputs viewer
    captures_escape: marking || about.turned_on || (drawing && can_draw) || selected !== null || dialog !== null,
    // the one people came for, while it stands out
    spotlit,
    // the one people opened, whatever they selected since
    spot_id,
    // the viewers' props
    viewer: {
      editableRegions: regions,
      selectedRegion: selected,
      onRegionSelect: select,
      // the other viewers point at it
      ...(media === 'image' ? { hoveredRegion: hovered, spotlightRegion: spotlit } : { hoveredRegion: hovered ?? spotlit }),
      onRegionHover: setHovered,
      drawing: drawing && can_draw,
      // people go on drawing until they stop
      keepDrawing: true,
      onDrawingChange: setDrawing,
      ...(media === 'image' ? { drawingRef: drawing_ref, regionTools: IMAGE_TOOLS, regionTool: tool, onRegionToolChange: setTool } : {}),
      drawingLabel: active_label ? { text: active_label, color: (color_by === 'label' && label_color(active_label)) || colors[draw_group?.id] } : null,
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
      focusRegion: opened_focus ?? focus,
      ...(media === 'image' ? { onImageSize: setImageSize } : { onImageSize: setImageSize, onMedia: setPlaying, onMarkingChange: setMarking, pageKeys: true }),
      ...(media === 'text' ? { onLinesPicked: () => about.setOn(false) } : {}),
    },
  };
};
