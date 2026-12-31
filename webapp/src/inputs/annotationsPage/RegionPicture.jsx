// A region of an input, shown without opening it: cut out of its image with what's around it and its outline, lines of a text as they were marked, the
// time of a sound, to play. About the whole input: its picture. For galleries: nothing here can be edited.
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Classes, Icon } from "@blueprintjs/core";

import { interval_words, lines_words } from "../../utils/runArea";
import { type_of } from "../annotations";
import { file_kind } from "../api";
import { TextLines, Waveform } from "../FilePreview";
import { markedLinesQuery, soundQuery } from "../fileStarts";
import { Thumbnail } from "../InputGrid";
import { image_size, is_drawn, picture_for, region_view } from "./regionView";
import styles from "./RegionPicture.module.css";

// The outline, over the picture: as wide at any scale, with a dark edge that shows on any image
const Outline = ({ region, color, view }) => {
  const type = type_of(region);
  const stroke = { fill: 'none', vectorEffect: 'non-scaling-stroke', strokeLinejoin: 'round' };
  const drawn = props => type === 'polygon' ? <polygon points={region.points.map(p => p.join(',')).join(' ')} {...props}/>
    : type === 'point' ? <circle cx={region.x} cy={region.y} r={view.w * 0.035} {...props}/>
    : <rect x={region.x} y={region.y} width={region.w} height={region.h} {...props}/>;
  return <g aria-hidden="true">
    {drawn({ ...stroke, stroke: 'rgba(17, 20, 24, 0.55)', strokeWidth: 4 })}
    {drawn({ ...stroke, stroke: color, strokeWidth: 2 })}
    {type === 'point' && <circle cx={region.x} cy={region.y} r={view.w * 0.008} fill={color}/>}
  </g>;
};

const Cut = ({ project, input, region, color, aspect, pixels, whole, label }) => {
  const [failed, setFailed] = useState(false);
  const size = image_size(region, input);
  const view = !size ? null : whole ? { x: 0, y: 0, w: size.width, h: size.height } : region_view(region, size, aspect);
  // without its size, we don't know where in it the region is
  if (!view || failed) return <span className={styles.whole} title={size ? undefined : "The image's size isn't known yet: all of it shows"}><Thumbnail project={project} input={input}/></span>;
  return <svg className={styles.cut} viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`} preserveAspectRatio="xMidYMid meet" role={label ? 'img' : undefined} aria-label={label} aria-hidden={!label || undefined}>
    <image href={picture_for(project, input, view, size, pixels)} width={size.width} height={size.height} preserveAspectRatio="none" onError={() => setFailed(true)}/>
    <Outline region={region} color={color} view={view}/>
  </svg>;
};

// Its waveform with a bit of what's around, and only its time plays
const Sound = ({ project, input, region, color, label }) => {
  const { data: sound, isPending } = useQuery(soundQuery(project, input));
  const audio = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [at, setAt] = useState(null);
  const { start, end } = region;
  const no_file = !isPending && !sound?.url;
  const toggle = event => {
    event.stopPropagation();
    if (playing) return audio.current.pause();
    for (const other of document.querySelectorAll('audio[data-region-sound]')) other.pause();
    audio.current.currentTime = start;
    // (paused before it started: not a failure)
    audio.current.play().catch(error => { if (error?.name !== 'AbortError') setFailed(true); });
  };
  const play = <button type="button" className={styles.play} tabIndex={-1} aria-label={`${playing ? 'Pause' : 'Play'} ${label}`} disabled={failed || !sound?.url} onClick={toggle} onDoubleClick={event => event.stopPropagation()}>
    <Icon icon={playing ? 'pause' : 'play'} size={sound?.levels ? 14 : 20}/>
  </button>;
  const long = <span className={Classes.TEXT_MUTED}>{failed ? "Your browser can't play this file" : no_file ? "The server can't read this file" : `${Math.round((end - start) * 10) / 10} s long`}</span>;
  return <span className={styles.sound} data-waveform={!!sound?.levels || undefined}>
    {sound?.levels ? <>
      <Waveform sound={sound} region={region} color={color} at={at}/>
      <span className={styles.controls}>{play}<span className={styles.time}>{interval_words(region)}</span>{long}</span>
    </> : <>{play}<span className={styles.time}>{interval_words(region)}</span>{long}</>}
    {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- recordings: there are none */}
    {!!sound?.url && <audio
      ref={audio} data-region-sound preload="none" src={`${sound.url}#t=${start},${end}`} onPlay={() => setPlaying(true)} onPause={() => { setPlaying(false); setAt(null); }}
      onError={() => setFailed(true)}
      // browsers stop at the end of the fragment, some a bit late
      onTimeUpdate={event => { setAt(event.target.currentTime); if (event.target.currentTime >= end) event.target.pause(); }}
    />}
  </span>;
};

const Quote = ({ project, input, region, width }) => {
  const { data: lines } = useQuery({ ...markedLinesQuery(project, input, region), enabled: !region.quote });
  if (region.quote) return <TextLines lines={region.quote.replace(/\n$/, '').split('\n')} first={region.first_line} width={width}/>;
  return lines ? <TextLines lines={lines} first={region.first_line} width={width}/> : <span className={styles.placeholder}><Icon icon="align-left" size={20}/>{lines_words(region)}</span>;
};

// `region`: an annotation of the app (annotations.js), or a region of the API. `color`: its set's. `aspect`: the frame's width / height, `pixels`: its width on
// the screen. `whole`: the region in all of its image. `label`: what screen readers say
export const RegionPicture = ({ project, input, region, color = '#fbb360', aspect = 4 / 3, pixels = 240, whole = false, label }) => {
  const type = region ? type_of(region) : 'whole';
  const kind = file_kind(input?.path);
  if (type === 'lines') return <Quote project={project} input={input} region={region} width={pixels / (globalThis.devicePixelRatio || 1)}/>;
  if (is_drawn(region)) return <>
    <Cut project={project} input={input} region={region} color={color} aspect={aspect} pixels={pixels} whole={whole} label={label}/>
    {type === 'interval' && <span className={styles.badge}><Icon icon="time" size={12}/>{interval_words(region)}</span>}
  </>;
  if (type === 'interval' && kind === 'audio') return <Sound project={project} input={input} region={region} color={color} label={label ?? interval_words(region)}/>;
  return <>
    <span className={styles.whole}><Thumbnail project={project} input={input}/></span>
    {type === 'interval' && <span className={styles.badge}><Icon icon="time" size={12}/>{interval_words(region)}</span>}
  </>;
};
