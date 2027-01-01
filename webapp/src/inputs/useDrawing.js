// Drawing regions, in the set people write in: whether they are, with which tool, and what it makes. Each kind of file has its own viewer to draw
// in, and they all call `create`. The label of what they draw next is useLabels.js'.
import { useRef } from "react";
import { Intent } from "@blueprintjs/core";

import { usePrefsStore } from "../stores/prefs";
import { toaster } from "../toaster";
import { centeredShape } from "../image-viewer/regionEditing";
import { has_lines, has_place, has_time, same_aspect, to_input_pixels } from "./annotations";

// What people draw on images. Videos and sounds have boxes and times
export const IMAGE_TOOLS = ['box', 'outline', 'point'];
const HOW = { box: 'drag on the image', outline: 'click each corner, or draw around it', point: 'click where it is' };
// what to do, on this kind of file
export const how_to_draw = (media, tool = 'box') => ({ audio: 'drag on the waveform', video: 'drag on the picture, or on the track for a time' })[media] ?? HOW[tool];

// What viewers draw, in the input's pixels (`size`: its size), and seconds. null: an outline that isn't one in the input's
const region_fields = (rect, size) => {
  if (has_lines(rect)) return { type: 'lines', first_line: rect.first_line, last_line: rect.last_line, quote: rect.quote ?? null };
  const placed_there = has_place(rect) ? to_input_pixels(rect, same_aspect({ width: rect.imageWidth, height: rect.imageHeight }, size) ? size : null) : {};
  if (!placed_there) return null;
  const { image_width, image_height, ...box } = placed_there;
  return { ...box, ...(image_width && image_height ? { image_width, image_height } : {}), ...(has_time(rect) ? { start: rect.start, end: rect.end } : {}) };
};

// `doing`, `does`: marking.js' state, and what changes it. `store`: useInputAnnotations'. `file`, `sets`, `about`: the editor's. `draw_keys`: the
// labels on the keys, in the set they write in
export const useDrawing = ({ input, doing, does, store, file, sets, about, draw_keys, is_settling }) => {
  const { drawing, active_label, just_picked } = doing;
  const { media, playing, frame } = file;
  const { draw_group } = sets;
  // the image viewer's
  const ref = useRef(null);
  // (not before we know what's there: the regions copied would be there twice)
  const can_draw = !!input && sets.can_write && !is_settling && !store.isPending && media !== 'other' && (media !== 'image' || !!frame.size) && !(media === 'text' && playing?.lines?.length === 0);

  const tool_setting = usePrefsStore(state => state.annotationTool);
  const rememberTool = usePrefsStore(state => state.setAnnotationTool);
  const tool_of = value => media === 'image' && IMAGE_TOOLS.includes(value) ? value : 'box';
  const tool = tool_of(tool_setting);
  const words = (label, value = tool) => `Drawing${label ? ` ${label}` : ''}: ${how_to_draw(media, value)}`;
  const setTool = value => {
    rememberTool(value);
    if (drawing) store.say(words(active_label, value));
  };
  const setOn = on => {
    does({ type: 'draw', on });
    if (on) about.setOn(false);
    // (the tool people just took: they start with it)
    if (on !== drawing) store.say(on ? words(null, tool_of(usePrefsStore.getState().annotationTool)) : 'Not drawing anymore');
  };
  // People press the label's key, then R to draw: they're drawing already, and go on. R again stops. => whether that was it
  const keepsDrawing = (value = tool) => {
    if (!drawing || !just_picked || value !== tool) return false;
    does({ type: 'drawing_said' });
    store.say(words(active_label));
    return true;
  };
  // Its key, before the image is there: like the image viewer's, the same again stops
  // (none: R, the last one)
  const takeTool = (value = tool) => {
    if (keepsDrawing(value)) return;
    if (drawing && value === tool) return setOn(false);
    setTool(value);
    if (!drawing) setOn(true);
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
    const fields = region_fields(rect, frame.size);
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

  return {
    can_draw,
    // stays on from input to input
    is_on: drawing,
    setOn,
    // a start was marked, and waits for its end: Esc forgets it
    starts: doing.starts,
    tool,
    setTool,
    takeTool,
    keepsDrawing,
    // what's said while they draw
    words,
    create,
    addRectangle,
    // An outline being drawn is kept, if it can be: before people go to another input, or close the viewer
    finish: () => ref.current?.finish(),
    ref,
  };
};
