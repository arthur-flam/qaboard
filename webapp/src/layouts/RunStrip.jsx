// The filmstrip next to the run cards: a small cover per run, in the page's order and sections. A card fills the screen or
// more: the strip says which runs are around the one people look at, and goes to any of them. Tiles, in miniature.
// It isn't there when it can't help (a few runs) or when the cards need its room.
import { memo, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@blueprintjs/core";

import { KindDot } from "../attention/Reason";
import { attention_text, relative_text } from "../attention/text";
import { runLabel, useRunNameShown } from "../components/runNames";
import { goToRun, useCurrentRunStore } from "../currentRun";
import { file_kind } from "../inputs/api";
import { ref } from "../publicIds";
import { usePrefsStore } from "../stores/prefs";
import { card_in_view } from "../viewers/runCards";
import { has_covers } from "./cover";
import { InputCover } from "./InputCover";
import { RunCover } from "./RunCover";
import { useCoverFacts } from "./useCoverFacts";
import styles from "./strip.module.css";

const ratio = 3 / 2;
const side = 72;
export const min_runs = 6;
// what the cards keep, at least
export const min_cards_width = 860;
const strip_width = 84;

// Without a picture: how much what decided changed, else the kind's mark
const NoCover = ({ output, attention }) => {
  if (output.is_failed) return <span className={styles.state}><Icon icon="error" size={14} aria-hidden/></span>;
  const change = attention?.change && relative_text(attention.change);
  return <span className={styles.state}>{change ?? <KindDot/>}</span>;
};

// Scrolling only draws the two runs whose mark changes
const Item = memo(({ strip, output, attention, at, is_stop, onLabel }) => {
  const name = runLabel(output, useRunNameShown(output));
  const { label, text } = attention ? attention_text(attention, strip.available_metrics, strip.labels?.reference) : {};
  const show = event => onLabel({ name, label, text, kind: attention?.kind, top: event.currentTarget.getBoundingClientRect().top, left: event.currentTarget.getBoundingClientRect().right + 14 });
  const state = <NoCover output={output} attention={attention}/>;
  return <li className={`qa-kind ${styles.item}`} data-kind={attention?.kind} data-strip-run={ref(output)} data-at={at || undefined}>
    <RunCover
      className={styles.cover}
      {...{ output, side, ratio }}
      config={strip.config} controls={strip.controls} facts={strip.facts}
      fallback={<InputCover project={strip.project} {...{ output, side, ratio }} label={false} state={output.is_failed ? state : null}>{state}</InputCover>}
    />
    <button
      type="button"
      className={styles.go}
      tabIndex={is_stop ? 0 : -1}
      aria-label={[name, label, text].filter(Boolean).join(', ')}
      aria-current={at || undefined}
      onClick={() => {
        // people scrolled away from the run they had gone to: back to it
        if (useCurrentRunStore.getState().run === ref(output)) goToRun(null);
        goToRun(ref(output));
      }}
      onPointerEnter={event => { if (event.pointerType === 'mouse') show(event); }}
      onPointerLeave={() => onLabel(null)}
      onFocus={event => { if (event.currentTarget.matches(':focus-visible')) show(event); }}
      onBlur={() => onLabel(null)}
    />
  </li>;
});

// The run people look at as they scroll: the card at the top of the screen, or the one they went to (viewers/runCards.js)
const useRunInView = top => {
  const [run, setRun] = useState(null);
  const update = useEffectEvent(() => setRun(card_in_view(top)));
  useEffect(() => {
    let frame = null;
    const onScroll = () => { frame ??= requestAnimationFrame(() => { frame = null; update(); }); };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);
  return run;
};

const Strip = ({ groups, onUnfold, top, project, attention, metrics, ref_batch, batch_id, outputs, config, controls, labels }) => {
  const facts = useCoverFacts({ batch: batch_id, outputs, ref_batch, attention, config, controls });
  const available_metrics = metrics?.available_metrics;
  const strip = useMemo(() => ({ project, config, controls, labels, facts, available_metrics }), [project, config, controls, labels, facts, available_metrics]);
  const nav = useRef(null);
  const [label, setLabel] = useState(null);
  const shown = groups.flatMap(({ runs }) => runs.map(([, output]) => String(ref(output))));
  const in_view = useRunInView(top);
  const at = shown.includes(in_view) ? in_view : shown[0];

  // the run people look at stays in view, but not while they go through the strip
  useEffect(() => {
    const element = nav.current?.querySelector(`[data-strip-run="${CSS.escape(at ?? '')}"]`);
    if (!element || nav.current.matches(':hover, :focus-within')) return;
    const { clientHeight, scrollTop } = nav.current;
    const { offsetTop, offsetHeight } = element;
    const margin = clientHeight / 4;
    if (offsetTop >= scrollTop + margin && offsetTop + offsetHeight <= scrollTop + clientHeight - margin) return;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    nav.current.scrollTo?.({ top: offsetTop - (clientHeight - offsetHeight) / 2, behavior: still ? 'instant' : 'smooth' });
  }, [at]);

  const onKeyDown = event => {
    const buttons = [...nav.current.querySelectorAll('button')];
    const index = buttons.indexOf(document.activeElement);
    const to = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (to === undefined || !buttons[to]) return;
    event.preventDefault();
    buttons[to].focus();
  };
  return <>
    {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
    <nav ref={nav} className={styles.strip} aria-label="Runs" onKeyDown={onKeyDown} onScroll={() => setLabel(null)}>
      {groups.map(({ section, folded, runs }) => <div key={section?.key ?? ''} className="qa-kind" data-kind={section?.kind ?? undefined}>
        {section && <button
          type="button"
          className={styles.section}
          tabIndex={-1}
          aria-label={`${section.label}, ${section.ids.length}`}
          aria-expanded={!folded}
          title={folded ? `Show: ${section.label}` : section.label}
          onClick={() => onUnfold(section)}
        >{section.kind ? <KindDot/> : <span className={styles.sectionName}>{section.label}</span>}<span>{section.ids.length}</span></button>}
        {/* oxlint-disable-next-line jsx-a11y/no-redundant-roles */}
        {runs.length > 0 && <ol role="list">
          {runs.map(([id, output]) => <Item key={id} {...{ strip, output }} attention={attention[id]} at={String(ref(output)) === at} is_stop={String(ref(output)) === at} onLabel={setLabel}/>)}
        </ol>}
      </div>)}
    </nav>
    {label && <div className={`qa-kind ${styles.label}`} data-kind={label.kind} style={{ top: label.top, left: label.left }} aria-hidden>
      <strong>{label.name}</strong>
      {label.label && <span><KindDot/>{label.text || label.label}</span>}
    </div>}
  </>;
};

/**
 * children: the cards. groups: [{ section, folded, runs: [[id, output]] }], in the page's order. onUnfold(section): goes to
 * it. top: where the page's fixed headers end. The rest is OutputCardsList's.
 */
export const WithRunStrip = ({ children, enabled, groups, ...props }) => {
  const box = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = box.current;
    setWidth(element.clientWidth);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(entries => setWidth(Math.round(entries[0].contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const wanted = usePrefsStore(state => state.runStrip);
  // colors and numbers alone don't say more than the sections do
  const { config, outputs } = props;
  const has_pictures = useMemo(() => has_covers(config) || outputs.some(({ test_input_id, test_input_path }) => test_input_id && ['image', 'video'].includes(file_kind(test_input_path))), [config, outputs]);
  const count = groups.reduce((total, { runs }) => total + runs.length, 0);
  const shows = enabled && wanted && has_pictures && count >= min_runs && width - strip_width >= min_cards_width;
  return <div ref={box} className={shows ? styles.withStrip : undefined}>
    {shows && <Strip groups={groups} {...props}/>}
    <div className={styles.cards}>{children}</div>
  </div>;
};
