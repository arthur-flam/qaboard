// What's around the lines of a text: over them, which ones show and the ways to go to others; under them, searching further than them
import { useEffect, useState } from "react";
import { Button, ButtonGroup } from "@blueprintjs/core";

import { format_bytes } from "../utils/bytes";
import { ctrl_key } from "../utils/keyNames";
import { plural_number } from "../utils/plural";
import { find_pattern } from "./textWindows";
import styles from "./TextInput.module.css";

const encoding_names = { 'windows-1252': 'Windows-1252', 'utf-16le': 'UTF-16', 'utf-16be': 'UTF-16' };
const number = line => line.toLocaleString('en');
const which_lines = ({ offset }, count) => offset === 0 ? `the first ${plural_number(count, 'line')}` : `lines ${number(offset + 1)} to ${number(offset + count)}`;

// part: useTextWindow's. count: the lines shown. before, after: how many annotations are in the lines that don't show. link: to the file
export const TextHead = ({ part, count, size, encoding, before, after, link, has_curves, shows_curves, onCurves, onFind, wraps, onWrap }) => {
  const { offset, more: truncated, busy } = part;
  const partial = truncated || offset > 0, which = which_lines(part, count);
  return <div className={styles.head}>
    <span>{partial ? `${which[0].toUpperCase()}${which.slice(1)}${part.lines_in_all ? ` of ${number(part.lines_in_all)}` : ''}` : plural_number(count, 'line')}</span>
    {encoding !== 'utf-8' && <span title={encoding === 'windows-1252' ? "This file isn't in UTF-8: it's read as Windows-1252, its accents can be wrong" : 'The file says it is in UTF-16'}>{encoding_names[encoding]}</span>}
    {partial && <>
      <span>{format_bytes(size)} in all. {link}</span>
      {busy?.what === 'lines'
        ? <><span role="status">Counting the lines… {Math.round(busy.progress * 100)}%</span><Button size="small" text="Stop" onClick={part.onStop}/></>
        : part.can_move && <ButtonGroup>
            <Button size="small" icon="double-chevron-up" aria-label="Go to the start" title="Go to the start (Home)" disabled={offset === 0} onClick={part.goToStart}/>
            <Button size="small" icon="chevron-up" aria-label="Previous lines" title="Previous lines" disabled={offset === 0} onClick={part.goToPrevious}/>
            <Button size="small" icon="chevron-down" aria-label="Next lines" title="Next lines" disabled={!truncated} onClick={part.goToNext}/>
            <Button size="small" endIcon="double-chevron-down" text="Go to the end" title="Go to the end (End)" disabled={!truncated} onClick={part.goToEnd}/>
          </ButtonGroup>}
      {before + after > 0 && <span>{[before > 0 && `${plural_number(before, 'annotation')} further up`, after > 0 && `${before > 0 ? number(after) : plural_number(after, 'annotation')} further down`].filter(Boolean).join(', ')}</span>}
      {!!part.problem && <span role="status">{part.problem}</span>}
    </>}
    <span className={styles.gap}/>
    {has_curves && <Button size="small" variant="minimal" icon="timeline-line-chart" text="Curves" title="The columns as curves, over the lines" active={shows_curves} aria-pressed={shows_curves} onClick={onCurves}/>}
    <Button size="small" variant="minimal" icon="search" text="Find" title={`Find in the file (${ctrl_key}+F)`} onClick={onFind}/>
    <Button size="small" variant="minimal" icon="wrap-lines" text="Wrap" title="Wrap the long lines" active={wraps} aria-pressed={wraps} onClick={onWrap}/>
  </div>;
};

// "Find" only knows the lines shown: `further` is what it looks for, when there are others. {is_finding, further: {pattern, key, count: in the lines shown}}
export const useFindFurther = (editor, partial) => {
  // (as a text: it changes for nothing)
  const [finding, setFinding] = useState(null);
  useEffect(() => {
    const state = editor?.getContribution?.('editor.contrib.findController')?.getState();
    if (!state) return undefined;
    const heard = state.onFindReplaceStateChange(() => {
      const { searchString, isRegex, wholeWord, matchCase, matchesCount } = state;
      setFinding(state.isRevealed ? JSON.stringify({ searchString, isRegex, wholeWord, matchCase, matchesCount }) : null);
    });
    return () => heard.dispose();
  }, [editor]);
  const { matchesCount, ...asked } = JSON.parse(partial && finding ? finding : '{}');
  const pattern = find_pattern(asked);
  const further = pattern && { pattern, key: JSON.stringify(asked), count: matchesCount };
  return { is_finding: !!finding, further };
};

// ...said, with a way to search the others
export const FindFurther = ({ further, part, count }) => {
  const { busy } = part;
  return <div className={styles.further} role="status">
    {busy?.what === 'search' ? <>Searching the rest… {Math.round(busy.progress * 100)}% <Button size="small" text="Stop" onClick={part.onStop}/></>
      : part.not_found === further.key ? (further.count > 0 ? 'Nowhere else in the file' : 'Nowhere in the file')
      : <>{further.count > 0 ? 'Only searched in' : 'Not in'} {which_lines(part, count)} <Button size="small" text="Search the rest" onClick={() => part.search(further.pattern, further.key)}/></>}
  </div>;
};
