// The small fields of Search automatically's form (OptimizeSetup.jsx and its rows)
import { useState } from "react";
import { Classes, Icon, InputGroup, Intent } from "@blueprintjs/core";
import styles from "./OptimizeSetup.module.css";

export const Code = ({ children }) => <code className={Classes.MONOSPACE_TEXT}>{children}</code>;

const NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i;
const text_of = value => value === undefined || value === null ? '' : String(value);

// A number input that lets users type ("0.", "1e-") and only writes valid numbers to the YAML. `onClear`: an empty one means something
export const NumberField = ({ value, onChange, onClear, integer = false, placeholder, width = 90, ...props }) => {
  const [text, setText] = useState(text_of(value));
  // the YAML changed elsewhere (YAML mode, reset...): only when the value changes, not as users type ("1e-")
  const [previous_value, setPreviousValue] = useState(value);
  if (!Object.is(value, previous_value)) {
    setPreviousValue(value);
    if (text.trim() === '' ? value !== undefined : Number(text) !== value) setText(text_of(value));
  }
  const reads = t => NUMBER.test(t.trim()) && (!integer || Number.isInteger(Number(t)));
  const valid = reads(text);
  return <InputGroup
    {...props}
    value={text}
    placeholder={placeholder}
    style={{ width }}
    intent={text && !valid ? Intent.DANGER : undefined}
    inputMode="decimal"
    onChange={e => {
      setText(e.target.value);
      if (reads(e.target.value)) onChange(Number(e.target.value));
      else if (!e.target.value.trim()) onClear?.();
    }}
    // what's shown is what's used
    onBlur={() => setText(valid ? String(Number(text)) : text_of(value))}
  />;
};

// A text written when people are done: a parameter's name is its key in the YAML, each letter would be another parameter
export const DoneField = ({ value, onDone, ...props }) => {
  const [text, setText] = useState(value);
  const [previous_value, setPreviousValue] = useState(value);
  if (value !== previous_value) {
    setPreviousValue(value);
    setText(value);
  }
  const done = () => text.trim() && text.trim() !== value ? onDone(text.trim()) : setText(value);
  return <InputGroup {...props} value={text} onChange={e => setText(e.target.value)} onBlur={done} onKeyDown={e => { if (e.key === 'Enter') done(); if (e.key === 'Escape') setText(value); }}/>;
};

// Values people type: numbers stay numbers, like in YAML
export const typed_value = text => {
  const trimmed = text.trim();
  if (NUMBER.test(trimmed)) return Number(trimmed);
  const words = { true: true, false: false, null: null };
  return Object.hasOwn(words, trimmed) ? words[trimmed] : trimmed;
};

// `code` in the messages, shared with qa optimize
export const Message = ({ text }) => text.split(/`([^`]+)`/).map((part, i) => i % 2 ? <Code key={i}>{part}</Code> : part);
export const RowErrors = ({ messages }) => messages.length > 0 && <div className={styles.error} role="alert">
  {messages.map(m => <div key={m}><Icon icon="error" size={12}/> <Message text={m}/></div>)}
</div>;
export const Hint = ({ icon = 'info-sign', children }) => <div className={`${styles.hint} ${Classes.TEXT_MUTED}`}><Icon icon={icon} size={12}/> <span>{children}</span></div>;
