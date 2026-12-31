// Files without a picture, in tiles (InputGrid.jsx, annotationsPage/): the first lines of a text, the waveform of a sound. `children`: what shows
// meanwhile, and when there's nothing to show.
import { useQuery } from "@tanstack/react-query";

import { time_text } from "../utils/runArea";
import { bars_of, soundQuery, sound_view, textStartQuery } from "./fileStarts";
import styles from "./FilePreview.module.css";

const max_lines = 24;
// A few lines wrap, to be read whole. More are cut at the right edge: more of them show
const wrapped_lines = 3;
// `first`: the number of the first line
export const TextLines = ({ lines, first = 1 }) => <span className={styles.text} data-wrap={lines.length <= wrapped_lines || undefined}>
  {lines.slice(0, max_lines).map((line, i) => <span key={i} className={styles.line}><span className={styles.number} aria-hidden="true">{first + i}</span><code>{line || ' '}</code></span>)}
</span>;

export const TextPreview = ({ project, input, children }) => {
  const { data: lines } = useQuery(textStartQuery(project, input));
  return lines ? <TextLines lines={lines}/> : children;
};

const bars_shown = 56;
// `sound`: soundQuery's. `region`: {start, end}, in `color`. `at`: where it plays, in seconds
export const Waveform = ({ sound, region, color, at = null }) => {
  const { from, to } = sound_view(sound.duration, region);
  const x = seconds => 100 * (seconds - from) / (to - from);
  const step = 100 / bars_shown;
  return <span className={styles.waveform} aria-hidden="true" style={{ '--region-color': color }}>
    <svg viewBox="0 0 100 100" preserveAspectRatio="none">
      {region && <rect className={styles.part} x={x(Math.max(from, region.start))} width={Math.max(0.5, x(Math.min(to, region.end)) - x(Math.max(from, region.start)))} y={0} height={100}/>}
      {bars_of(sound, { from, to }, bars_shown).map((level, i) => {
        const middle = from + (i + 0.5) * (to - from) / bars_shown;
        const height = Math.max(2, 100 * level);
        return <rect key={i} className={region && middle >= region.start && middle <= region.end ? styles.marked : styles.bar} x={i * step + step * 0.15} width={step * 0.7} y={50 - height / 2} height={height}/>;
      })}
    </svg>
    {at !== null && at >= from && at <= to && <span className={styles.head} style={{ left: `${x(at)}%` }}/>}
  </span>;
};

// `label`: what it is, "Audio · .wav"
export const SoundPreview = ({ project, input, label, children }) => {
  const { data: sound } = useQuery(soundQuery(project, input));
  if (!sound?.levels) return children;
  return <span className={styles.sound}>
    <Waveform sound={sound}/>
    <span className={styles.said} data-sound-said>{label}<span>{time_text(Math.round(sound.duration * 10) / 10)}</span></span>
  </span>;
};
