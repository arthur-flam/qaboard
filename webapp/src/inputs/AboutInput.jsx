// What people say of the whole input, at the top of the Annotations panel: labels, why, "nothing to mark", and who said what (useAboutInput.js).
// The keys: T opens the field and makes 1-9 for the file, N says there's nothing to mark (InputViewer.jsx hears them, before the viewers do).
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Classes, Icon, Tag } from "@blueprintjs/core";

import { groupLabelsQuery, NOTHING_TO_MARK, person } from "./annotations";
import { DescriptionField, leave_field } from "./annotationFields";
import { suggest } from "./labelKeys";
import { without_marks } from "./annotationsPage/Tile";
import { full_date, relative } from "./dates";
import { plural_number } from "../utils/plural";
import label_styles from "./RegionLabel.module.css";
import { scrollInPanel } from "./scrollInPanel";
import styles from "./AboutInput.module.css";

const cx = (...names) => names.filter(Boolean).join(' ');

// Type, Enter: said. The suggestions are the set's labels. Several, separated by commas
const LabelInput = ({ editor, onDone }) => {
  const { about, draw_group, file_keys } = editor;
  const id = useId();
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState(null);
  const [open, setOpen] = useState(false);
  const input = useRef(null);
  // Enter or Esc is leaving the field: what it says is already saved, or forgotten
  const over = useRef(false);
  const parts = text.split(','), typed = parts.at(-1), before = parts.slice(0, -1);
  const { data: known } = useQuery(groupLabelsQuery(draw_group?.id, typed, editor.project));
  const { options, completes } = suggest(typed, { ...file_keys, known, taken: [...about.labels, ...before.map(part => part.trim())], max: 7 });
  const shown = open && options.length > 0;
  // nothing typed: Enter says nothing by itself
  const marked = chosen !== null && options[chosen] ? chosen : typed.trim() && options.length ? 0 : null;

  // with what was typed after the T, before there was a field
  const [opened, setOpened] = useState(0);
  if (opened !== about.field) {
    setOpened(about.field);
    if (about.field && about.field_text) {
      setText(about.field_text);
      setOpen(true);
    }
  }
  // T again, on the next input or here
  useEffect(() => {
    if (!about.field) return;
    input.current?.focus({ preventScroll: true });
    // once: not on the next input
    about.closeField();
    // oxlint-disable-next-line react/exhaustive-deps
  }, [about.field]);
  const save = labels => {
    about.add(labels);
    setText('');
    setChosen(null);
  };
  const latest = useRef(null);
  useLayoutEffect(() => { latest.current = () => text.trim() && about.add(parts); });
  // the next input while typing: said of the one it was typed for (the panel is another one for each input)
  useEffect(() => () => latest.current?.(), []);
  const take = option => [...before, option.label];
  const leave = () => {
    setOpen(false);
    // the focus moves now, before `text` is another
    over.current = true;
    leave_field(input.current);
    over.current = false;
    onDone?.();
  };
  const onKeyDown = event => {
    const { key } = event;
    // the viewer's: the next input
    if (key === 'PageDown' || key === 'PageUp') return;
    event.stopPropagation();
    if (key === 'Escape') {
      event.preventDefault();
      setText('');
      return leave();
    }
    if (key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (marked !== null) save(take(options[marked]));
      else if (text.trim()) save(parts);
      return leave();
    }
    if (key === 'Backspace' && !text && about.labels.length > 0) {
      event.preventDefault();
      return about.toggle(about.labels.at(-1));
    }
    if ((key === 'ArrowDown' || key === 'ArrowUp') && options.length > 0) {
      event.preventDefault();
      setOpen(true);
      const step = key === 'ArrowDown' ? 1 : -1;
      return setChosen(((marked ?? (step > 0 ? -1 : 0)) + step + options.length) % options.length);
    }
    const completed = options[chosen ?? completes];
    if (key === 'Tab' && !event.shiftKey && typed.trim() && completed) {
      event.preventDefault();
      setText([...before, completed.label].join(', '));
      setChosen(null);
    }
  };
  return <div className={styles.input} data-label-field="">
    <input
      ref={input}
      value={text}
      onChange={event => { setText(event.target.value); setChosen(null); setOpen(true); }}
      onFocus={() => setOpen(true)}
      onBlur={() => {
        setOpen(false);
        if (text.trim() && document.hasFocus() && !over.current) save(parts);
      }}
      onKeyDown={onKeyDown}
      placeholder={about.labels.length ? 'Add…' : `Label the ${editor.noun}…`}
      aria-label={`Label the ${editor.noun}`}
      aria-keyshortcuts="t"
      role="combobox"
      aria-expanded={shown}
      aria-controls={`${id}-options`}
      aria-activedescendant={shown && marked !== null ? `${id}-${marked}` : undefined}
      aria-autocomplete="list"
      autoComplete="off"
      spellCheck={false}
      maxLength={500}
    />
    {shown && <div id={`${id}-options`} className={cx(styles.options, Classes.DARK)} role="listbox" aria-label="Labels">
      {/* its keys are the field's */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events */}
      {options.map((option, i) => <div
        key={option.is_new ? '+' : option.label} id={`${id}-${i}`} role="option" tabIndex={-1} aria-selected={i === marked}
        className={cx(label_styles.option, i === marked && label_styles.marked)}
        onMouseDown={event => event.preventDefault()}
        onClick={() => save(take(option))}
      >
        <span className={label_styles.text}>{option.is_new ? <>New label <strong>{option.label}</strong></> : option.label}</span>
        {i === marked ? <kbd className={label_styles.key}>↵</kbd> : i === completes ? <kbd className={label_styles.key}>Tab</kbd> : option.count ? <span className={label_styles.key} title={plural_number(option.count, 'annotation')}>{option.count}</span> : null}
      </div>)}
    </div>}
  </div>;
};

const Other = ({ editor, annotation }) => {
  const group = editor.group_of(annotation.group);
  const row = useRef(null);
  const selected = editor.selected === annotation.id;
  useEffect(() => { if (selected) scrollInPanel(row.current); }, [selected]);
  const is_me = String(annotation.created_by?.id) === String(editor.user?.user_id);
  return <li ref={row}>
    <button type="button" className={styles.other} aria-current={selected} title={`In ${group?.name ?? 'a set'}, ${relative(annotation.updated_at ?? annotation.created_at)}`} onClick={() => editor.setSelected(selected ? null : annotation.id)}>
      <span className={styles.said}>
        {annotation.labels.map(label => <Tag key={label} minimal>{label}</Tag>)}
        {annotation.description && <span className={styles.why}>{without_marks(annotation.description)}</span>}
      </span>
      <span className={styles.who} title={full_date(annotation.updated_at ?? annotation.created_at)}>{is_me ? 'You' : person(annotation.created_by) ?? 'Someone'} · {group?.name}</span>
    </button>
  </li>;
};

const Key = ({ children }) => <kbd className={Classes.KEY}>{children}</kbd>;

export const AboutInput = ({ editor, details }) => {
  const { about, noun } = editor;
  const { mine, labels, others } = about;
  const [describing, setDescribing] = useState(false);
  const field = useRef(null);
  useEffect(() => {
    if (describing) field.current?.querySelector('textarea')?.focus();
  }, [describing]);
  if (!about.can_write && others.length === 0 && !mine) return null;
  const nothing = labels.includes(NOTHING_TO_MARK);
  const said = labels.filter(label => label !== NOTHING_TO_MARK);
  // marked since, in the same set
  const regions = editor.annotations.filter(a => a.group === mine?.group && a.id !== mine.id && a.type !== 'whole').length;
  return <section aria-label={`About this ${noun}`} className={cx(styles.about, about.turned_on && styles.on)}>
    <h3 className={styles.title}>
      About this {noun}
      {about.can_write && <Button
        size="small" variant="minimal" text={<Key>T</Key>} active={about.turned_on} aria-pressed={about.turned_on} aria-label={`Label the ${noun} with the keys`}
        title={about.turned_on ? `The keys 1–9 label the ${noun}, on the next ones too. Esc stops` : `Type a label, and make the keys 1–9 label the ${noun} (T)`}
        onClick={() => about.turned_on ? about.setOn(false) : about.openField()}
      />}
    </h3>
    {about.can_write && <>
      <div className={styles.field}>
        {said.map(label => <Tag key={label} minimal onRemove={() => about.toggle(label)}>{label}</Tag>)}
        <LabelInput editor={editor}/>
      </div>
      <div className={styles.actions}>
        <Button
          size="small" variant={nothing ? 'solid' : 'minimal'} active={nothing} aria-pressed={nothing} aria-keyshortcuts="n" icon={nothing ? 'tick-circle' : 'circle'}
          text={<>Nothing to mark {!editor.whole_selected && <Key>N</Key>}</>}
          title={nothing ? 'You looked, and found nothing to mark. Click to take it back' : `Say that you looked and found nothing: the ${noun} gets the label “${NOTHING_TO_MARK}”, that the Inputs page can filter by`}
          onClick={about.toggleNothing}
        />
        {!mine?.description && !describing && <Button size="small" variant="minimal" icon="align-left" text="Describe" title="Say more than a label" onClick={() => setDescribing(true)}/>}
        {!!mine && <Button size="small" variant="minimal" icon="history" title="Its history, and who said it" aria-label={`What you said of the ${noun}: details`} active={editor.selected === mine.id} onClick={() => editor.setSelected(editor.selected === mine.id ? null : mine.id)}/>}
      </div>
      {nothing && regions > 0 && <p className={styles.note} role="status">
        <Icon icon="info-sign" size={12}/> It has {plural_number(regions, 'annotation')} since. <Button size="small" variant="minimal" text="Remove “nothing to mark”" onClick={about.toggleNothing}/>
      </p>}
      {(!!mine?.description || describing) && <div ref={field} onBlur={() => setDescribing(false)}>
        <DescriptionField description={mine?.description} onChange={about.describe}/>
      </div>}
    </>}
    {!about.can_write && mine && <ul className={styles.others}><Other editor={editor} annotation={mine}/></ul>}
    {others.length > 0 && <ul className={styles.others} aria-label={`What others say of the ${noun}`}>
      {others.map(annotation => <Other key={annotation.id} editor={editor} annotation={annotation}/>)}
    </ul>}
    {details}
  </section>;
};
