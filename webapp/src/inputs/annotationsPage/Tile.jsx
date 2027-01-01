// A tile of the gallery: the region, then what it says, why, and where it is
import { useId } from "react";
import { Classes, Icon, Tag } from "@blueprintjs/core";

import { without_marks } from "../../utils/withoutMarks";
import { person, size_words, type_of } from "../annotations";
import { file_kind, full_path, input_name } from "../api";
import { Swatch } from "../facets";
import { TilePick } from "../TilePick";
import tiles from "../tiles.module.css";
import { kinds } from "./browse";
import { caption_height } from "./layout";
import { RegionPicture } from "./RegionPicture";
import styles from "./page.module.css";

const maker = annotation => person(annotation.created_by);
const tile_name = annotation => `${annotation.labels.join(', ') || 'no label'}, ${kinds[type_of(annotation)].name.toLowerCase()} on ${input_name(annotation.input)}${type_of(annotation) === 'whole' && maker(annotation) ? `, by ${maker(annotation)}` : ''}`;

// What it is, when people point at its picture
const about = (annotation, set) => [
  annotation.labels.join(', ') || 'no label',
  [set && `in ${set.name}`, maker(annotation) && `by ${maker(annotation)}`].filter(Boolean).join(', '),
].filter(Boolean).join('\n');

// `one_set`: the page has the annotations of one set: its name isn't repeated
export const Tile = ({ project, annotation, set, one_set, color, group, picture, width, whole, selected, deleted, pick, ...props }) => {
  const { input } = annotation;
  const type = type_of(annotation);
  const file = input_name(input);
  // in the group of a set or an input, all of them have it
  const where = [group !== 'input' && <span key="input" title={full_path(input)}>{file}</span>, group !== 'set' && !one_set && !!set && <span key="set" className={styles.of_set} title={`In the set ${set.name}`}><Swatch color={color}/>{set.name}</span>].filter(Boolean);
  const id = useId();
  // a sound has a button to play it. Else, what says what it is comes first: not a page of text, for who listens to the page
  const plays = type === 'interval' && file_kind(input.path) === 'audio';
  return <div
    role="gridcell"
    aria-selected={selected}
    aria-label={`${tile_name(annotation)}${deleted ? ', deleted' : ''}`}
    aria-describedby={id}
    className={`${tiles.tile} ${styles.tile}${deleted ? ` ${styles.deleted}` : ''}`}
    {...props}
  >
    <div className={styles.picture} style={{ height: picture }} title={about(annotation, set)} aria-hidden={!plays || undefined}>
      <RegionPicture project={project} input={input} region={annotation} color={annotation.color ?? color} pixels={width * (globalThis.devicePixelRatio || 1)} whole={whole} label={plays ? tile_name(annotation) : undefined}/>
      {deleted && <Tag className={styles.deleted_tag}>deleted</Tag>}
    </div>
    {/* (the tile's name and its description say it: not twice) */}
    <div id={id} aria-hidden className={styles.caption} style={{ height: caption_height }}>
      <span className={styles.labels} title={annotation.labels.join(', ')}>
        {annotation.labels.length > 0 ? annotation.labels.join(', ') : <span className={Classes.TEXT_MUTED} style={{ fontWeight: 400 }}>no label</span>}
      </span>
      <span className={`${styles.line} ${annotation.description ? '' : Classes.TEXT_MUTED}`} title={annotation.description || undefined}>
        {/* two people can say two things of a file: whose opinion it is */}
        {type === 'whole' && !!maker(annotation) && <><Icon icon="person" size={12} className={styles.kind}/>{maker(annotation)}{annotation.description ? ': ' : ''}</>}
        {annotation.description ? without_marks(annotation.description) : !(type === 'whole' && maker(annotation)) && <><Icon icon={kinds[type].icon} size={12} className={styles.kind} title={kinds[type].name}/>{type === 'whole' ? 'whole input' : size_words(annotation)}</>}
      </span>
      <span className={`${styles.line} ${styles.where} ${Classes.TEXT_MUTED}`}>{where}</span>
    </div>
    <TilePick checked={selected} label={`Select ${tile_name(annotation)}`} pick={pick}/>
  </div>;
};
