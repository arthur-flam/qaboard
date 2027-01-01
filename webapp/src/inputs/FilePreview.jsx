// Files without a picture, in tiles (InputGrid.jsx, annotationsPage/): the first lines of a text, the waveform of a sound. `children`: what shows
// meanwhile, and when there's nothing to show.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { time_text } from "../utils/runArea";
import { bars_of, height_of, is_silent, soundQuery, sound_view, textStartQuery } from "./fileStarts";
import styles from "./FilePreview.module.css";

const max_lines = 24;
// a tile has room for less
const max_line_length = 1000;
// What all the lines start with, e.g. the date and hour of a log's: cut before a word or a number that differs. '' when it's short
export const shared_start = lines => {
  const said = lines.filter(line => line.trim());
  if (said.length < 2) return '';
  let length = 0;
  while (length < said[0].length && said.every(line => line[length] === said[0][length])) length++;
  // (not a regex: on a line of one long word, it would start again from each of its letters)
  while (length > 0 && /[\p{L}\p{N}]/u.test(said[0][length - 1])) length--;
  return length >= 8 ? said[0].slice(0, length) : '';
};
// How to show the lines in a tile of this width (FilePreview.module.css: its fonts, tiles are 4:3): whole when there's room, else without what they
// all start with, else each cut after as many rows as they can all have. {start: dropped, rows: per line, null: no limit}
export const lines_layout = (lines, width) => {
  const rows = Math.max(1, Math.floor((width * 0.75 - 8) / 16)), chars = Math.max(1, Math.floor((width - 42) / 6.7));
  const fits = (cut, most = Infinity) => lines.reduce((sum, line) => sum + Math.min(most, Math.max(1, Math.ceil((line.length - cut) / chars))), 0) <= rows;
  if (fits(0)) return { start: '', rows: null };
  const start = shared_start(lines);
  // (the … that stands for it)
  const cut = start ? start.length - 1 : 0;
  if (fits(cut)) return { start, rows: null };
  let most = 1;
  while (fits(cut, most + 1)) most++;
  return { start, rows: most };
};
// `first`: the number of the first line. `width`: about the tile's, in pixels
export const TextLines = ({ lines, first = 1, width = 220 }) => {
  const shown = lines.slice(0, max_lines).map(line => line.slice(0, max_line_length));
  const { start, rows } = lines_layout(shown, width);
  return <span className={styles.text} data-wrap={rows !== 1 || undefined} style={rows > 1 ? { '--rows': rows } : undefined} data-clamp={rows > 1 || undefined}>
    {shown.map((line, i) => <span key={i} className={styles.line}><span className={styles.number} aria-hidden="true">{first + i}</span><code>{start && line.startsWith(start) ? <><span title={start}>…</span>{line.slice(start.length)}</> : line || ' '}</code></span>)}
  </span>;
};

// Its children once it's near the screen: they read files
export const NearScreen = ({ children }) => {
  const [element, setElement] = useState(null);
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (!element) return undefined;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setNear(true); }, { rootMargin: '200px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return near ? children : <span ref={setElement}/>;
};

// `onUnread`: told when the file can't be read
const useUnread = (unread, onUnread) => useEffect(() => {
  if (unread) onUnread?.();
  // oxlint-disable-next-line react/exhaustive-deps -- when it changes
}, [unread]);

export const TextPreview = ({ project, input, onUnread, children }) => {
  const { data: lines, isError } = useQuery(textStartQuery(project, input));
  useUnread(isError, onUnread);
  return lines ? <TextLines lines={lines}/> : children;
};

const bars_shown = 56;
// `sound`: soundQuery's. `region`: {start, end}, in `color`. `at`: where it plays, in seconds
export const Waveform = ({ sound, region, color, at = null }) => {
  const { from, to } = sound_view(sound.duration, region);
  const x = seconds => 100 * (seconds - from) / (to - from);
  const step = 100 / bars_shown;
  const bars = bars_of(sound, { from, to }, bars_shown);
  // what's said is about the time marked, not what is around it
  const silent = is_silent(region ? bars_of(sound, { from: region.start, to: region.end }, bars_shown) : bars);
  return <span className={styles.waveform} style={{ '--region-color': color }}>
    {silent && <span className="qa-sr-only">silent</span>}
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {region && <rect className={styles.part} x={x(Math.max(from, region.start))} width={Math.max(0.5, x(Math.min(to, region.end)) - x(Math.max(from, region.start)))} y={0} height={100}/>}
      {bars.map((level, i) => {
        const middle = from + (i + 0.5) * (to - from) / bars_shown;
        const height = 100 * height_of(level);
        return <rect key={i} className={region && middle >= region.start && middle <= region.end ? styles.marked : styles.bar} x={i * step + step * 0.15} width={step * 0.7} y={50 - height / 2} height={height}/>;
      })}
    </svg>
    {at !== null && at >= from && at <= to && <span className={styles.head} aria-hidden="true" style={{ left: `${x(at)}%` }}/>}
  </span>;
};

// `label`: what it is, "Audio · .wav"
export const SoundPreview = ({ project, input, label, onUnread, children }) => {
  const { data: sound, isError } = useQuery(soundQuery(project, input));
  useUnread(isError || sound === null, onUnread);
  if (!sound?.levels) return children;
  return <span className={styles.sound}>
    <Waveform sound={sound}/>
    <span className={styles.said} data-sound-said>{label}<span>{time_text(Math.round(sound.duration * 10) / 10)}</span></span>
  </span>;
};
