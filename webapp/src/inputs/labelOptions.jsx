// What the fields that give labels suggest (RegionLabel.jsx, AboutInput.jsx, annotationFields.jsx). What's marked, and what Enter, Tab and leaving save,
// is each field's: one corrects a region's label, the other adds to what's said of the file.
import { useQuery } from "@tanstack/react-query";

import { useDebounced } from "../utils/useDebounced";
import { groupLabelsQuery } from "./annotations";
import styles from "./RegionLabel.module.css";

// The set's labels: [{label, count}]. Its most used at once, then those with what's typed, once people stop typing
export const useKnownLabels = (group_id, typed, project) => {
  const q = useDebounced(typed.trim(), 200);
  const most_used = useQuery(groupLabelsQuery(group_id, '', project)).data ?? none;
  const found = useQuery(groupLabelsQuery(group_id, q, project)).data ?? none;
  return q ? [...found, ...most_used.filter(({ label }) => !found.some(other => other.label === label))] : most_used;
};
const none = [];

// The one that ArrowDown or ArrowUp goes to, from `marked` (null: none yet)
export const next_option = (key, marked, count) => {
  const step = key === 'ArrowDown' ? 1 : -1;
  return ((marked ?? (step > 0 ? -1 : 0)) + step + count) % count;
};

// `options`, `completes`: suggest()'s (labelKeys.js). `hint(option)`: what's at the end of the others. `id`: the field's, for its aria-controls
export const LabelOptions = ({ id, options, marked, completes, hint, onTake, className }) => <div id={`${id}-options`} className={className} role="listbox" aria-label="Labels">
  {/* its keys are the field's */}
  {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events */}
  {options.map((option, i) => <div
    key={option.is_new ? '+' : option.label}
    id={`${id}-${i}`}
    role="option"
    tabIndex={-1}
    aria-selected={i === marked}
    className={`${styles.option} ${i === marked ? styles.marked : ''}`}
    // the field keeps the focus until the click
    onMouseDown={event => event.preventDefault()}
    onClick={() => onTake(option)}
  >
    <span className={styles.text}>{option.is_new ? <>New label <strong>{option.label}</strong></> : option.label}</span>
    {i === marked ? <kbd className={styles.key}>↵</kbd> : i === completes ? <kbd className={styles.key}>Tab</kbd> : hint(option)}
  </div>)}
</div>;
