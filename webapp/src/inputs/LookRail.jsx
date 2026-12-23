// Next to the grid sorted by look (?sort=look): what the whole list goes through, from its first input to its last, as a
// column of thumbnails. Each stands for as many inputs, so a kind of scene that takes three of them is a common one.
// Click one to go there. The frame is what's on the screen, the blue marks are the selected inputs.
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import styled from "styled-components";
import { Classes, Colors } from "@blueprintjs/core";

import { Thumbnail } from "./InputGrid";
import { matchingIdsQuery } from "./api";


const thumb_height = 45;
const gap = 3;
// lists shorter than this many screens: scrolling shows them
const min_screens = 3;

const Rail = styled.nav`
  position: sticky;
  top: 66px;
  flex: none;
  width: 66px;
  box-sizing: border-box;
  padding-left: 6px;

  ol {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: ${gap}px;
  }
  button {
    display: block;
    width: 60px;
    height: ${thumb_height}px;
    padding: 0;
    border: 0;
    border-radius: 3px;
    overflow: hidden;
    background: rgba(143, 153, 168, 0.15);
    cursor: pointer;
    outline-offset: 1px;
  }
  button:hover {
    box-shadow: 0 0 0 2px rgba(45, 114, 210, 0.6);
  }
  button:focus-visible {
    outline: 2px solid ${Colors.BLUE3};
  }
  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .qa-input-placeholder {
    display: none;
  }
  .qa-rail-screen {
    position: absolute;
    left: 3px;
    right: -3px;
    box-sizing: border-box;
    border: 2px solid var(--qa-rail-frame, ${Colors.DARK_GRAY5});
    border-radius: 4px;
    box-shadow: 0 0 0 1px var(--qa-rail-halo, ${Colors.WHITE});
    pointer-events: none;
  }
  .${Classes.DARK} & .qa-rail-screen {
    --qa-rail-frame: ${Colors.WHITE};
    --qa-rail-halo: ${Colors.BLACK};
  }
  .qa-rail-mark {
    position: absolute;
    left: -2px;
    width: 4px;
    border-radius: 1px;
    background: ${Colors.BLUE3};
  }
  .${Classes.DARK} & .qa-rail-mark {
    background: ${Colors.BLUE5};
  }
  /* a phone: the thumbnails need the width */
  @container inputs (max-width: 640px) {
    display: none;
  }
`;

// The positions the rail shows: the middle of each of `n` equal parts of the list
export const rail_positions = (count, n) => Array.from({ length: Math.min(n, count) }, (_, i) => Math.floor((i + 0.5) * count / Math.min(n, count)));

// Where the selected inputs are in the list, as few marks as the rail's pixels allow: [{from, to}], shares of the list
export const selection_marks = (ids, selected, bins) => {
  if (!selected.size || !ids.length) return [];
  const marked = new Set();
  ids.forEach((id, i) => selected.has(id) && marked.add(Math.floor(i / ids.length * bins)));
  const marks = [];
  for (const bin of [...marked].sort((a, b) => a - b)) {
    const last = marks.at(-1);
    if (last && last.to === bin) last.to = bin + 1;
    else marks.push({ from: bin, to: bin + 1 });
  }
  return marks.map(({ from, to }) => ({ from: from / bins, to: to / bins }));
};

// `grid`: a ref to the element that holds the grid, as tall as the whole list
export const LookRail = ({ project, filters, grid, selection, count }) => {
  const { data } = useQuery(matchingIdsQuery(project, filters));
  const ids = useMemo(() => data?.ids ?? [], [data]);
  // the window's height, and what part of the grid it shows
  const [view, setView] = useState({ height: 0, from: 0, to: 0, screens: 0 });
  useEffect(() => {
    const measure = () => {
      const box = grid.current?.getBoundingClientRect();
      if (!box?.height) return;
      const top = 66;
      const next = {
        height: window.innerHeight,
        from: Math.max(0, (top - box.top) / box.height),
        to: Math.min(1, (window.innerHeight - box.top) / box.height),
        screens: box.height / window.innerHeight,
      };
      setView(v => Object.keys(next).every(k => Math.abs(v[k] - next[k]) < 1e-5) ? v : next);
    };
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    // the grid's height changes with its columns, and with what the filters match; the page's with what's above the grid.
    // Called once when it starts observing, too
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (grid.current) observer?.observe(grid.current);
    observer?.observe(document.body);
    return () => {
      window.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [grid]);

  if (view.screens < min_screens || !ids.length || ids.length !== count) return null;
  // room for the selection's bar below
  const n = Math.max(4, Math.floor((view.height - 66 - 90) / (thumb_height + gap)));
  const height = n * (thumb_height + gap) - gap;
  // its row, a third down the screen: with those before and after it
  const goTo = position => {
    const box = grid.current.getBoundingClientRect();
    window.scrollTo({ top: window.scrollY + box.top + position / ids.length * box.height - view.height / 3 });
  };
  const at = share => share * height;
  return <Rail aria-label="Go through the inputs by look">
    <ol style={{ height }}>
      {rail_positions(ids.length, n).map(position => <li key={ids[position]}>
        <button type="button" title={`Go to ${(position + 1).toLocaleString('en')} of ${ids.length.toLocaleString('en')}`} aria-label={`Go to input ${(position + 1).toLocaleString('en')} of ${ids.length.toLocaleString('en')}`} onClick={() => goTo(position)}>
          <Thumbnail project={project} input={{ id: ids[position] }} about_folder={false}/>
        </button>
      </li>)}
    </ol>
    {selection_marks(ids, selection.selected, Math.round(height / 2)).map(({ from, to }) => <span key={from} className="qa-rail-mark" style={{ top: at(from), height: Math.max(3, at(to - from)) }}/>)}
    <span className="qa-rail-screen" style={{ top: at(view.from) - 3, height: Math.max(8, at(view.to - view.from) + 6) }}/>
  </Rail>;
};
