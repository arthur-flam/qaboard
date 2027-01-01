// The labels at hand: those on the keys 1-9, what these keys are for now (the file, the region selected, those ticked, the next ones drawn), and the
// colors of the regions by label. Which labels a set's keys have, and what the fields suggest: labelKeys.js.
import { usePrefsStore } from "../stores/prefs";
import { annotation_label, clean_labels, is_whole, NOTHING_TO_MARK } from "./annotations";
import { label_color, useLabelKeys, with_main_label } from "./labelKeys";

// `annotation`: the one selected, or null. `drawn_labeled`: marking.js', its id as it is now. `draw_keys`: useLabelKeys' of the set they write in.
// `edit`: changes an annotation. `editable(id)`, `find(id)`: of the input shown. The others: as for useDrawing
export const useLabels = ({ project, doing, does, store, file, sets, about, ticks, drawing, edit, annotation, drawn_labeled, draw_keys, editable, find, is_settling }) => {
  const { active_label } = doing;
  const { media, frame } = file;
  const { group_of, draw_group } = sets;
  const selected = annotation?.id ?? null;
  // Something said of the file is selected, other than what they say of it in its field: the keys are for it
  const whole_selected = !!annotation && is_whole(annotation) && annotation !== about.mine && !about.turned_on && annotation.can_edit !== false && !!group_of(annotation.group)?.can_edit;
  // The labels are those of the set of what's selected, not those of the one they write in
  const its_group = annotation && (whole_selected || !about.active) ? group_of(annotation.group) : null;
  const keys_group = its_group?.can_edit ? its_group : draw_group;
  const its_keys = useLabelKeys(project, keys_group);
  const label_keys = keys_group === draw_group ? draw_keys : its_keys;
  // (just drawn with a label: the keys are for the next one)
  const for_selected = selected !== null && selected !== drawn_labeled && editable(selected);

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
    if (ticks.here.length > 0) {
      if (add) return false;
      does({ type: 'stop_labeling' });
      for (const id of new Set(ticks.here.map(pick => pick.annotation.group))) draw_keys.used_in(group_of(id), [main]);
      ticks.relabelMany(ticks.here, labels => with_main_label(labels, main));
      return true;
    }
    if (for_selected) {
      does({ type: 'stop_labeling' });
      const { labels } = find(selected);
      edit.label(selected, { labels: !add ? with_main_label(labels, main) : labels.includes(main) ? labels.filter(l => l !== main) : [...labels, main] });
      return true;
    }
    // no lines are picked: of the file
    if (media === 'text' && about.can_write) return of_file();
    if (!drawing.can_draw || add) return false;
    const next = toggle && active_label === main ? null : main;
    does({ type: 'next_label', label: next });
    // the one just drawn has the label before: maybe it's that one they want to change
    const last = next && drawn_labeled !== null && find(drawn_labeled);
    store.say(next ? drawing.words(next) : 'The next regions have no label', undefined, {
      action: last && editable(last.id) && last.labels[0] !== next ? { text: 'The last one too', title: `Change the last region you drew, ${annotation_label(last) || 'without a label'}, to ${next}`, onClick: () => edit.label(last.id, { labels: with_main_label(last.labels, next) }) } : null,
    });
    if (next) draw_keys.used([next]);
    return true;
  };

  const color_by = usePrefsStore(state => state.annotationColorBy);
  const setColorBy = usePrefsStore(state => state.setAnnotationColorBy);
  return {
    // useLabelKeys', of the set `keys_group`: that of what the keys are for
    label_keys,
    keys_group,
    // and of the set they write in: for what they say of the file
    draw_keys,
    // for everyone who annotates in the set: for who has its settings
    declareLabels: labels => sets.group_info.update(keys_group, { labels: clean_labels(labels) }),
    // the keys aren't what they'll be: their labels, and for regions, whether there's an image to draw on
    is_waiting: is_settling || draw_keys.isPending || its_keys.isPending || (media === 'image' && !about.active && sets.can_write && !frame.size && !frame.problem),
    // 'file', the one 'selected', the 'next' ones
    keys_for: whole_selected ? 'selected' : about.active ? 'file' : for_selected ? 'selected' : media === 'text' ? 'file' : 'next',
    whole_selected,
    // of the next regions
    active_label,
    pickLabel,
    // N: of the file, or of what's selected
    markNothing: () => whole_selected ? edit.label(selected, { labels: [NOTHING_TO_MARK] }) : about.toggleNothing(),
    // 'set' or 'label': whose each region is, or what it is. Labels on the keys each have a color; the others', from their name, may be the same as another's
    color_by,
    setColorBy,
    color_of: label => label_color(label, draw_keys.keys),
  };
};
