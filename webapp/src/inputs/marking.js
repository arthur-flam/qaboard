// What people are doing in the viewer of inputs, apart from what they annotate: the region selected, the one whose label field is open, whether
// they draw, and with which label. Each thing they do changes several of these together: it's an action here (useAnnotationEditor.js sends them).
// Ids may be the temporary one of a region saved since: who reads them says which (pendingAnnotations.js' keyOf).
export const not_marking = {
  selected: null,
  // the one they were brought to: they didn't select it themselves
  brought: null,
  // {id}: shown large, or played from its start. A new object each time
  focus: null,
  // stays on from input to input
  drawing: false,
  // the label of the next regions, picked with its key: they're drawn with it
  active_label: null,
  // its key was the last thing: it started the drawing, that R after it doesn't stop
  just_picked: false,
  // the last one drawn with it: the keys then change the next region's label, not its own, until people select it
  drawn_labeled: null,
  // the region whose label field is open next to it: {id, key, drawn}. `drawn`: it was just made
  labeling: null,
  // how many were: a field opened again is another one, that doesn't keep what was typed in the one before
  fields: 0,
  // a start was marked, and waits for its end
  starts: false,
};

const opens_field = (state, field) => ({ ...state, labeling: { ...field, key: state.fields + 1 }, fields: state.fields + 1 });
// by people, or for them: the keys are for it
const selects = (state, { id, keeps_field = false }) => ({ ...state, selected: id, brought: null, drawn_labeled: null, labeling: keeps_field ? state.labeling : null });

const actions = {
  // another input: those who were drawing still are, with the same label
  input: state => ({ ...state, selected: null, brought: null, labeling: null, just_picked: false, starts: false }),
  // `keeps_field`: it's the one whose field is open
  select: selects,
  // hidden, or deleted
  unselect: state => ({ ...state, selected: null, labeling: null }),
  show: (state, action) => ({ ...selects(state, action), brought: action.id, focus: { id: action.id } }),
  edit_label: (state, action) => opens_field(selects(state, action), { id: action.id }),
  stop_labeling: state => ({ ...state, labeling: null }),
  // a region was made. `opens`: its label field
  drawn: (state, { id, opens }) => {
    const next = { ...state, selected: id, just_picked: false, drawn_labeled: state.active_label ? id : null, labeling: null };
    return opens ? opens_field(next, { id, drawn: true }) : next;
  },
  draw: (state, { on }) => ({ ...state, drawing: on, just_picked: false, ...(on ? {} : { active_label: null, drawn_labeled: null }) }),
  // null: no label, and they go on as they were
  next_label: (state, { label }) => ({ ...state, active_label: label, ...(label ? { drawing: true, just_picked: true } : {}) }),
  // R after the label's key: they were drawing already
  drawing_said: state => ({ ...state, just_picked: false }),
  start: (state, { waits }) => ({ ...state, starts: waits }),
};
export const marking = (state, action) => actions[action.type](state, action);
