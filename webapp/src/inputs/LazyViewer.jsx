// The viewer of inputs. Its code is downloaded once the page shows its inputs (preload.js), or when one is opened: pages don't wait for it.
// Meanwhile it's already a dialog: Esc closes it, the page behind doesn't hear the keys, and the viewer does what they're for once it's there
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, Classes, Intent, Overlay2, Spinner } from "@blueprintjs/core";

import { Callout } from "../components/headings";
import { is_typing } from "../utils/keyboard";
import { loadInputViewer } from "./preload";
import styles from "./LazyViewer.module.css";

// once downloaded: the next ones open at once
let downloaded = null;

const Opening = ({ error, is_trying, onRetry, onClose, onKey }) => {
  const hear = useRef(null);
  // mostly it's there at once: nothing shows, that people would click just as it goes
  const [is_slow, setIsSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setIsSlow(true), 150);
    return () => clearTimeout(timer);
  }, []);
  useLayoutEffect(() => {
    hear.current = event => {
      if (event.altKey || event.ctrlKey || event.metaKey || ['Tab', 'Shift'].includes(event.key)) return;
      if (['Enter', ' '].includes(event.key) && event.target.closest?.('button')) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') onClose();
      else if (!event.repeat) onKey({ key: event.key, code: event.code, shiftKey: event.shiftKey });
    };
  });
  useEffect(() => {
    const listener = event => hear.current(event);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, []);
  return <Overlay2 isOpen onOpening={node => node.focus({ preventScroll: true })} onClose={onClose} canOutsideClickClose={false} hasBackdrop={false} autoFocus={false} enforceFocus usePortal className={Classes.DARK} transitionDuration={0}>
    <div role="dialog" aria-modal="true" aria-label="Opening the viewer" tabIndex={-1} data-slow={is_slow || undefined} className={`${styles.opening} ${Classes.DARK}`}>
      {is_slow && <Button className={styles.close} icon="cross" text="Close" aria-label="Close the viewer" onClick={onClose}/>}
      {error ? <Callout role="alert" intent={Intent.WARNING} icon="offline" title="The viewer couldn't be loaded" className={styles.failed}>
        <p>Your connection may have been lost. If QA-Board was updated since you opened this page, reload it: this input opens again.</p>
        <div className={styles.actions}>
          <Button intent={Intent.PRIMARY} icon={is_trying ? <Spinner size={16}/> : 'refresh'} text={is_trying ? 'Trying again…' : 'Try again'} onClick={is_trying ? undefined : onRetry}/>
          <Button icon="repeat" text="Reload the page" onClick={() => window.location.reload()}/>
        </div>
      </Callout> : is_slow && <Spinner aria-label="Loading the viewer"/>}
    </div>
  </Overlay2>;
};

// A key pressed before the viewer was there. Browsers don't write in fields for keys that scripts send: a label typed after T
const press = key => {
  const target = document.activeElement ?? document.body;
  const goes_on = target.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true }));
  if (!goes_on || !is_typing(target) || !(target instanceof HTMLInputElement)) return;
  const text = key.key === 'Backspace' ? target.value.slice(0, -1) : key.key.length === 1 ? target.value + key.key : target.value;
  if (text === target.value) return;
  // React only hears of values set like browsers do
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(target, text);
  target.dispatchEvent(new Event('input', { bubbles: true }));
};

export const InputViewer = props => {
  const [Viewer, setViewer] = useState(() => downloaded);
  // (what failed shows until it's there: its button keeps the focus)
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(null);
  const pressed = useRef([]);
  useEffect(() => {
    if (Viewer) return undefined;
    let is_open = true;
    loadInputViewer().then(module => {
      downloaded = module.InputViewer;
      if (is_open) setViewer(() => downloaded);
    }).catch(failure => { if (is_open) setFailed({ attempt, error: failure }); });
    return () => { is_open = false; };
  }, [Viewer, attempt]);

  useEffect(() => {
    if (!Viewer) return undefined;
    // one at a time: each can change what the next one does
    let timer;
    const next = () => {
      const key = pressed.current.shift();
      if (!key) return;
      press(key);
      timer = setTimeout(next);
    };
    if (pressed.current.length > 0) timer = setTimeout(next);
    return () => clearTimeout(timer);
  }, [Viewer]);

  // closed before it was there: back to where people are in the grid, like the viewer does
  const latest = useRef(null);
  useEffect(() => { latest.current = { is_there: !!Viewer, index: props.index }; });
  useEffect(() => () => {
    const { is_there, index } = latest.current;
    if (!is_there) requestAnimationFrame(() => document.querySelector(`[role="gridcell"][data-index="${index}"]`)?.focus());
  }, []);

  if (Viewer) return <Viewer {...props}/>;
  return <Opening error={failed?.error} is_trying={!!failed && failed.attempt !== attempt} onClose={props.onClose} onKey={key => pressed.current.push(key)} onRetry={() => setAttempt(attempt + 1)}/>;
};
