// The fields of an annotation in the panel (AnnotationsPanel.jsx, AboutInput.jsx): its labels, why it's there, and where it is.
// Typed edits are saved on Enter or when the field loses the focus (also when the panel closes): never lost silently.
// Esc leaves a field, so that the viewer's keys work again: it keeps a description and labels, and puts numbers back.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Classes, Colors, FormGroup, Intent, TagInput, TextArea } from "@blueprintjs/core";

import { toaster } from "../toaster";
import { plural_number } from "../utils/plural";
import { clampRect, sameRect, snapRect } from "../image-viewer/regionEditing";
import { clean_labels } from "./annotations";
import { useKnownLabels } from "./labelOptions";
import { between, quote_of } from "./textLines";
import { time_text } from "../utils/runArea";
/** @import { Editor } from "./useAnnotationEditor" */


// The keys are the viewer's again: on the page's body, its Esc wouldn't be heard
export const leave_field = field => {
  const dialog = field.closest('[role="dialog"]');
  if (dialog) dialog.focus({ preventScroll: true });
  else field.blur();
};

// A value users type, saved on Enter or blur, and when the field goes away. Esc leaves the field: it puts back what was
// there, or with `keep` saves like the blur.
// commit(value) is called when the text changed.
/** @param {string} text
 * @param {(value: any) => void} commit
 * @param {{ parse?: (text: string) => { value?: any, error?: string }, what?: string, keep?: boolean }} [options] */
export const useDraft = (text, commit, { parse = value => ({ value }), what = 'your change', keep = false } = {}) => {
  const [draft, setDraft] = useState(null);
  const [problem, setProblem] = useState(null);
  const latest = useRef(null);
  useLayoutEffect(() => { latest.current = { draft, text, commit, parse }; });
  const cancelled = useRef(false);
  const save = () => {
    if (draft === null || cancelled.current) return true;
    if (draft === text) {
      setDraft(null);
      return true;
    }
    const parsed = parse(draft);
    if (parsed.error) {
      setProblem(parsed.error);
      return false;
    }
    setDraft(null);
    setProblem(null);
    commit(parsed.value);
    return true;
  };
  // unmounted while typing, e.g. another annotation selected or the viewer closed: saved, or said
  useEffect(() => () => {
    const { draft, text, commit, parse } = latest.current ?? {};
    if (draft === null || draft === undefined || draft === text) return;
    const parsed = parse(draft);
    if (parsed.error) toaster.show({ message: `${what} wasn't saved: ${parsed.error}`, intent: Intent.WARNING, timeout: 8000 });
    else commit(parsed.value);
    // oxlint-disable-next-line react/exhaustive-deps
  }, []);
  return {
    value: draft ?? text,
    dirty: draft !== null && draft !== text,
    problem,
    onChange: event => {
      setDraft(event.target.value);
      setProblem(null);
    },
    onBlur: save,
    onKeyDown: event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        save();
      } else if (event.key === 'Escape') {
        // not the viewer's Esc
        event.preventDefault();
        event.stopPropagation();
        if (!keep) {
          cancelled.current = true;
          setDraft(null);
          setProblem(null);
        }
        leave_field(event.currentTarget);
        cancelled.current = false;
      }
    },
  };
};

const integer = (min, name, unit) => text => {
  const value = Number(String(text).trim());
  if (!/^-?\d+$/.test(String(text).trim())) return { error: `${name} is a whole number${unit ? ` of ${unit}` : ''}` };
  if (value < min) return { error: `${name} is at least ${min}` };
  return { value };
};

const decimal = (min, name) => text => {
  const value = Number(String(text).trim().replace(',', '.'));
  return !String(text).trim() || !Number.isFinite(value) ? { error: `${name} is a number of pixels` } : value < min ? { error: `${name} is at least ${min}` } : { value: Number(value.toFixed(2)) };
};

const NumberField = ({ name, label, value, min, unit = 'pixels', parse = integer, onCommit, disabled }) => {
  const field = useDraft(String(value ?? ''), onCommit, { parse: parse(min, name, unit), what: `The new ${name}` });
  // typed, then saved together: held, they don't make a change each
  const onKeyDown = event => {
    const step = { ArrowUp: 1, ArrowDown: -1 }[event.key];
    if (!step || !/^-?\d+$/.test(field.value)) return field.onKeyDown(event);
    event.preventDefault();
    field.onChange({ target: { value: String(Math.max(min, Number(field.value) + step * (event.shiftKey ? 10 : 1))) } });
  };
  return <label>
    {label}
    <input
      className={`${Classes.INPUT} ${Classes.SMALL} ${field.problem ? Classes.INTENT_DANGER : ''}`}
      inputMode="numeric"
      aria-label={unit ? `${label} (${unit})` : label}
      aria-invalid={!!field.problem}
      title={field.problem ?? undefined}
      disabled={disabled}
      value={field.value}
      onChange={field.onChange}
      onBlur={field.onBlur}
      onKeyDown={onKeyDown}
    />
  </label>;
};

// "12.4", "1:02.5" or "1:02:03" => seconds
const seconds = name => text => {
  const parts = String(text).trim().replace(',', '.').split(':');
  if (parts.length > 3 || !parts.every((part, i) => i === parts.length - 1 ? /^\d+(\.\d*)?$/.test(part) : /^\d+$/.test(part))) return { error: `The ${name} is a time: 12.4, or 1:02.5` };
  return { value: Number(parts.reduce((total, part) => total * 60 + Number(part), 0).toFixed(6)) };
};
const TimeField = ({ name, value, onCommit, disabled }) => {
  const id = useId();
  const field = useDraft(time_text(value), onCommit, { parse: seconds(name), what: `The new ${name}` });
  return <label>
    {name}
    <input
      className={`${Classes.INPUT} ${Classes.SMALL} ${field.problem ? Classes.INTENT_DANGER : ''}`}
      aria-label={`${name} (time)`}
      aria-invalid={!!field.problem}
      aria-describedby={field.problem ? `${id}-problem` : undefined}
      disabled={disabled}
      value={field.value}
      onChange={field.onChange}
      onBlur={field.onBlur}
      onKeyDown={field.onKeyDown}
    />
    {field.problem && <span id={`${id}-problem`} className="qa-problem" role="status">{field.problem}</span>}
  </label>;
};
// `file`: the editor's (useShownFile.js)
/** @param {{ file: Editor['file'], annotation: any, onChange: (changes: object) => void, disabled: boolean }} props */
export const TimeFields = ({ file, annotation, onChange, disabled }) => {
  const [problem, setProblem] = useState(null);
  const { playing, media } = file;
  // the frames it has, the last one included: what a video's counter says
  const first = media === 'video' ? playing?.frameAt(annotation.start) ?? null : null, last = first === null ? null : Math.max(first, (playing.frameAt(annotation.end) ?? first) - 1);
  const commit = key => value => {
    const next = { start: annotation.start, end: annotation.end, [key]: value };
    // in the file, and on a frame
    const fit = file.fit_time(next);
    const valid = fit.start < fit.end;
    setProblem(playing && value > playing.duration ? `The ${media === 'video' ? 'video' : 'sound'} ends at ${time_text(playing.duration)}` : valid ? null : 'The end is after the start');
    if (valid && fit[key] !== annotation[key]) onChange({ [key]: fit[key] });
  };
  return <div>
    <div className="qa-rect-fields qa-time-fields" role="group" aria-label="When">
      <TimeField name="start" value={annotation.start} onCommit={commit('start')} disabled={disabled}/>
      <TimeField name="end" value={annotation.end} onCommit={commit('end')} disabled={disabled}/>
      <label>length<span style={{ lineHeight: '24px', color: Colors.LIGHT_GRAY5 }}>{Number((annotation.end - annotation.start).toFixed(3))} s</span></label>
    </div>
    {first !== null && <div className="qa-muted" style={{ fontSize: 11, marginTop: 2 }}>{first === last ? `Frame ${first}` : `Frames ${first} to ${last}`}</div>}
    {problem && <div className="qa-problem" role="status">{problem}</div>}
  </div>;
};

// x, y, w, h in the input's pixels: kept inside the image when its size is known
export const RectFields = ({ annotation, onChange, disabled }) => {
  const [note, setNote] = useState(null);
  const bounds = annotation.image_width && annotation.image_height ? { width: annotation.image_width, height: annotation.image_height } : null;
  const commit = key => value => {
    const current = { x: annotation.x, y: annotation.y, w: annotation.w, h: annotation.h };
    // imported boxes can have decimals: edited here, a box is on whole pixels
    const typed = snapRect({ ...current, [key]: value });
    const rect = clampRect(typed, bounds);
    setNote(!sameRect(rect, typed) ? `Kept inside the image (${bounds.width}×${bounds.height}): ${rect.w}×${rect.h} at (${rect.x}, ${rect.y})` : null);
    const changes = Object.fromEntries(Object.entries(rect).filter(([k, v]) => current[k] !== v));
    if (Object.keys(changes).length > 0) onChange(changes);
  };
  return <div>
    <div className="qa-rect-fields" role="group" aria-label="Region, in the input's pixels">
      <NumberField name="x" label="x" value={annotation.x} min={0} onCommit={commit('x')} disabled={disabled}/>
      <NumberField name="y" label="y" value={annotation.y} min={0} onCommit={commit('y')} disabled={disabled}/>
      <NumberField name="width" label="w" value={annotation.w} min={1} onCommit={commit('w')} disabled={disabled}/>
      <NumberField name="height" label="h" value={annotation.h} min={1} onCommit={commit('h')} disabled={disabled}/>
    </div>
    {note && <div className="qa-muted" role="status" style={{ fontSize: 12, marginTop: 4 }}>{note}</div>}
    {bounds && <div className="qa-muted" style={{ fontSize: 11, marginTop: 2 }}>In the pixels of the input ({bounds.width}×{bounds.height})</div>}
  </div>;
};

// A point of an image. One between two pixels keeps its decimals
export const PointFields = ({ annotation, onChange, disabled }) => {
  const { image_width, image_height } = annotation;
  const commit = (key, most) => value => {
    const inside = most ? Math.min(value, most) : value;
    if (inside !== annotation[key]) onChange({ [key]: inside });
  };
  return <div className="qa-rect-fields" role="group" aria-label="Point, in the input's pixels">
    <NumberField name="x" label="x" parse={decimal} value={annotation.x} min={0} onCommit={commit('x', image_width)} disabled={disabled}/>
    <NumberField name="y" label="y" parse={decimal} value={annotation.y} min={0} onCommit={commit('y', image_height)} disabled={disabled}/>
  </div>;
};

// The lines of a text, both included. `text`: what shows of the file: {lines, truncated: there's more after, offset: how many are before, total: when it's known}
export const LinesFields = ({ annotation, text, onChange, disabled }) => {
  const [problem, setProblem] = useState(null);
  const { lines = [], offset = 0 } = text ?? {};
  const count = !text ? Infinity : text.total ?? (text.truncated ? Infinity : offset + lines.length);
  const commit = key => value => {
    const next = { first_line: annotation.first_line, last_line: annotation.last_line, [key]: value };
    const why = next.first_line > next.last_line ? 'The last line is after the first one' : next.last_line > count ? `The file has ${plural_number(count, 'line')}` : null;
    setProblem(why);
    if (!why && value !== annotation[key]) onChange({ ...between(next.first_line, next.last_line, Infinity), quote: next.first_line > offset && next.last_line <= offset + lines.length ? quote_of(lines, next.first_line - offset, next.last_line - offset) || null : null });
  };
  return <div>
    <div className="qa-rect-fields qa-time-fields" role="group" aria-label="Which lines">
      <NumberField name="the first line" label="first line" unit="" value={annotation.first_line} min={1} onCommit={commit('first_line')} disabled={disabled}/>
      <NumberField name="the last line" label="last line" unit="" value={annotation.last_line} min={1} onCommit={commit('last_line')} disabled={disabled}/>
    </div>
    {problem && <div className="qa-problem" role="status">{problem}</div>}
  </div>;
};

// Labels, autocompleted from the set's: the first is the box's main label
export const LabelsField = ({ annotation, group, project, onChange, disabled }) => {
  const id = useId();
  const [text, setText] = useState('');
  const suggestions = useKnownLabels(disabled ? undefined : group?.id, text, project);
  const labels = annotation.labels ?? [];
  const add = values => {
    const next = clean_labels([...labels, ...values]);
    if (next.length !== labels.length) onChange(next);
    setText('');
  };
  return <FormGroup label="Labels" labelFor={`${id}-labels`} style={{ margin: 0 }}>
    <TagInput
      values={labels}
      onAdd={add}
      onRemove={(_, index) => onChange(labels.filter((__, i) => i !== index))}
      inputValue={text}
      onInputChange={event => setText(event.target.value)}
      addOnBlur
      addOnPaste
      separator={/[,\n\r]/}
      disabled={disabled}
      placeholder={labels.length ? '' : disabled ? 'No labels' : 'e.g. night, street, then Enter'}
      inputProps={{ id: `${id}-labels`, list: `${id}-suggestions`, autoComplete: 'off' }}
      // Enter and Esc give the keys back to the viewer: R draws the next one. What was typed is added, like on blur
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        leave_field(event.target);
      }}
      tagProps={{ minimal: true }}
      fill
    />
    <datalist id={`${id}-suggestions`}>
      {suggestions.filter(s => !labels.includes(s.label)).slice(0, 20).map(s => <option key={s.label} value={s.label}>{plural_number(s.count, 'annotation')}</option>)}
    </datalist>
  </FormGroup>;
};


// Why the box is there and what to look at. Saved on blur (Enter adds a line; Esc leaves the field, and saves)
export const DescriptionField = ({ description, onChange }) => {
  const id = useId();
  const field = useDraft(description ?? '', text => onChange(text.trim()), { what: 'The description', keep: true });
  return <FormGroup label="Description" labelFor={`${id}-description`} style={{ margin: 0 }}>
    <TextArea
      id={`${id}-description`}
      fill
      autoResize
      rows={2}
      maxLength={10000}
      placeholder="Why it's here, what to look at. e.g. The green tint should be gone"
      value={field.value}
      onChange={field.onChange}
      onBlur={field.onBlur}
      onKeyDown={event => {
        // Enter adds a line here: Ctrl+Enter saves
        if (event.key === 'Enter' && !(event.ctrlKey || event.metaKey)) return;
        field.onKeyDown(event);
      }}
    />
  </FormGroup>;
};
