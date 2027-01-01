// A tile of the gallery: the region, then what it says, why, and where it is
import { Checkbox, Classes, Icon, Tag } from "@blueprintjs/core";

import { size_words, type_of } from "../annotations";
import { full_path, input_name } from "../api";
import { kinds } from "./browse";
import { RegionPicture } from "./RegionPicture";
import styles from "./page.module.css";

const maker = annotation => annotation.created_by && (annotation.created_by.full_name || annotation.created_by.user_name);
export const tile_name = annotation => `${annotation.labels.join(', ') || 'no label'}, ${kinds[type_of(annotation)].name.toLowerCase()} on ${input_name(annotation.input)}${type_of(annotation) === 'whole' && maker(annotation) ? `, by ${maker(annotation)}` : ''}`;

// What it is, when people point at its picture
const about = (annotation, set) => [
  annotation.labels.join(', ') || 'no label',
  [set && `in ${set.name}`, maker(annotation) && `by ${maker(annotation)}`].filter(Boolean).join(', '),
].filter(Boolean).join('\n');

// Descriptions are plain text, where people write Markdown out of habit: without its marks, one line has more of what they say
export const without_marks = text => text
  .replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, '$1')
  .replace(/^\s*(?:#{1,6}|>|[-*+])\s+/gm, '')
  .replace(/(\*\*|__|~~|`)(?=\S)(.+?)(?<=\S)\1/g, '$2')
  .replace(/(?<![\w*_])([*_])(?=[^\s*_])([^*_\n]+)(?<=\S)\1(?![\w*_])/g, '$2');

// `one_set`: the page has the annotations of one set: its name isn't repeated
export const Tile = ({ project, annotation, set, one_set, color, group, picture, width, whole, selected, deleted, onToggle, ...props }) => {
  const { input } = annotation;
  const type = type_of(annotation);
  const file = input_name(input);
  // in the group of a set or an input, all of them have it
  const where = [group !== 'input' && <span key="input" title={full_path(input)}>{file}</span>, group !== 'set' && !one_set && !!set && <span key="set" className={styles.of_set} title={`In the set ${set.name}`}><span className={styles.swatch} style={{ background: color }}/>{set.name}</span>].filter(Boolean);
  return <div
    role="gridcell"
    aria-selected={selected}
    className={`${styles.tile}${deleted ? ` ${styles.deleted}` : ''}`}
    {...props}
  >
    <div className={styles.picture} style={{ height: picture }} title={about(annotation, set)}>
      <RegionPicture project={project} input={input} region={annotation} color={annotation.color ?? color} pixels={width * (globalThis.devicePixelRatio || 1)} whole={whole} label={tile_name(annotation)}/>
      {deleted && <Tag className={styles.deleted_tag}>deleted</Tag>}
    </div>
    <div className={styles.caption}>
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
    {/* after what it's about, for who hears it. Its clicks don't open the tile */}
    {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- only stops clicks, the checkbox inside is the control */}
    <span className={styles.pick} onClick={event => event.stopPropagation()}>
      <Checkbox checked={selected} aria-label={`Select ${tile_name(annotation)}`} tabIndex={-1} onChange={onToggle}/>
    </span>
  </div>;
};
