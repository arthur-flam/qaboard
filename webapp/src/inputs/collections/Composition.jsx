// What's in a version, before its inputs are listed: how many of each kind, where, what their metadata says, who annotated them, what to check.
// Each number filters the page (filters.js): the inputs below, and the other numbers. A fact is counted without its own filter: its other
// values stay there to switch to (backend/backend/inputs/collection_contents.py).
import { useState } from "react";
import { Button, Classes, Icon } from "@blueprintjs/core";

import { Link } from "../../routing/router";
import { usePrefsStore } from "../../stores/prefs";
import { plural_number } from "../../utils/plural";
import { annotations_path } from "../annotationsPage/browse";
import { format_number, is_range } from "../api";
import { facet_kind, is_unique, value_label } from "../Metadata";
import { bin_range, can_log, guess_scale, scale_of } from "../scale";
import { ref } from "../../publicIds";
import { QueryError } from "../../components/states";
import { kinds, toggled_range, toggled_value } from "./filters";
import styles from "./page.module.css";

const rows_shown = 4;
// metadata keys shown before people ask for the others
const facts_shown = 4;
// ...when this share of the inputs has them
const least_share = 0.25;

const Fact = ({ title, note, children }) => <section className={styles.fact} aria-label={title}>
  <h3>{title}{note && <span>{note}</span>}</h3>
  {children}
</section>;

// Values and how many inputs have each, a bar behind: of the most in the list. `rows`: [{key, label, title, count, pressed, onClick, icon}]
const Values = ({ rows, more_words = 'more' }) => {
  const [all, setAll] = useState(false);
  const most = Math.max(1, ...rows.map(row => row.count));
  // those that filter stay in view
  const shown = all || rows.length <= rows_shown + 1 ? rows : rows.filter((row, i) => i < rows_shown || row.pressed);
  return <ul className={all ? styles.all_values : undefined}>
    {shown.map(row => <li key={row.key}>
      <button type="button" className={styles.value} aria-pressed={!!row.pressed} title={row.title} style={{ '--share': `${100 * row.count / most}%` }} onClick={row.onClick}>
        {row.icon && <Icon icon={row.icon} size={12} className={Classes.TEXT_MUTED}/>}
        <span className={styles.value_name}>{row.label}</span>
        <span className={`${styles.value_count} ${Classes.TEXT_MUTED}`}>{row.count.toLocaleString('en')}</span>
      </button>
    </li>)}
    {(all || shown.length < rows.length) && <li><button type="button" className={styles.more} onClick={() => setAll(!all)}>{all ? 'fewer' : `${rows.length - shown.length} ${more_words}`}</button></li>}
  </ul>;
};

// Numbers: how many inputs in each range, a click keeps them
const Histogram = ({ facet, filter, scale: scale_name, onRange }) => {
  const scale = scale_of(facet, scale_name);
  const bins = scale.histogram;
  const most = Math.max(1, ...bins.map(bin => bin.count));
  const range = is_range(filter) ? filter : null;
  return <div>
    <div className={styles.bins} role="group" aria-label={`${facet.key}, how many inputs by value${scale.kind === 'log' ? ', on a log scale' : ''}`}>
      {bins.map((bin, i) => {
        const { min, max } = bin_range(facet, bin, i === bins.length - 1);
        const kept = !range || (max >= (range.min ?? -Infinity) && min <= (range.max ?? Infinity));
        const words = `${min === max ? format_number(min) : `${format_number(min)} to ${format_number(max)}`}: ${plural_number(bin.count, 'input')}`;
        return <button key={bin.start} type="button" className={styles.bin} data-out={!kept || undefined} disabled={bin.count === 0} title={words} aria-label={words} aria-pressed={!!range && kept} onClick={() => onRange({ min, max })}>
          <span style={{ height: bin.count ? `${Math.max(8, 100 * bin.count / most)}%` : 0 }}/>
        </button>;
      })}
    </div>
    <div className={`${styles.axis} ${Classes.TEXT_MUTED}`}><span>{format_number(facet.min)}</span>{scale.kind === 'log' && <span>log</span>}<span>{format_number(facet.max)}</span></div>
  </div>;
};

const MetadataFact = ({ project, facet, filters, total, set }) => {
  const filter = filters.meta[facet.key];
  const chosen = usePrefsStore(state => state.metadataScales?.[project ?? '']?.[facet.key]);
  const without = total - facet.count;
  const note = without > 0 ? `${without.toLocaleString('en')} without` : null;
  if (facet_kind(facet, filter) === 'range' && facet.histogram?.length) return <Fact title={facet.key} note={note}>
    <Histogram facet={facet} filter={filter} scale={can_log(facet) ? chosen ?? guess_scale(facet) : 'linear'} onRange={range => set(toggled_range(filters, facet.key, range))}/>
  </Fact>;
  const kept = Array.isArray(filter) ? filter : [];
  // numbers in their order: 1, 2, 3
  const values = facet.type === 'number' ? [...facet.values].sort((a, b) => Number(a.value) - Number(b.value)) : facet.values;
  return <Fact title={facet.key} note={note}>
    <Values rows={[...values, ...kept.filter(value => !values.some(v => v.value === value)).map(value => ({ value, count: 0 }))].map(({ value, count }) => ({
      key: value, label: value_label(facet, value), title: value, count, pressed: kept.includes(value), onClick: () => set(toggled_value(filters, facet.key, value)),
    }))}/>
    {facet.distinct > facet.values.length && <p className={Classes.TEXT_MUTED}>and {(facet.distinct - facet.values.length).toLocaleString('en')} rarer values</p>}
  </Fact>;
};

const useful = (facet, filters) => !!filters.meta[facet.key] || (facet.distinct > 1 && !is_unique(facet));

export const Composition = ({ project, collection, is_latest, summary, filters, set, error, refetch, busy }) => {
  const [all_facts, setAllFacts] = useState(false);
  if (error) return <QueryError error={error} refetch={refetch} what="what's in it" compact/>;
  if (!summary) return <div className={`${styles.facts} ${styles.facts_loading}`} aria-busy="true" aria-label="Counting what's in it">
    {Array.from({ length: 4 }, (_, i) => <section key={i} className={styles.fact}><h3 className={Classes.SKELETON}>Counting</h3>{Array.from({ length: 4 }, (_, j) => <p key={j} className={Classes.SKELETON}>value</p>)}</section>)}
  </div>;
  const { inputs, annotations, metadata } = summary;
  const several_kinds = summary.kinds.length > 1 || !!filters.kind;
  // the keys most inputs have say the most of what's in it: the server lists them first
  const keys = metadata.filter(facet => useful(facet, filters));
  const shown_keys = all_facts ? keys : keys.filter((facet, i) => (i < facts_shown && facet.count >= least_share * inputs) || filters.meta[facet.key]);
  const constant = metadata.filter(facet => !filters.meta[facet.key] && facet.distinct === 1 && facet.count === inputs);
  const unique = metadata.filter(facet => !filters.meta[facet.key] && is_unique(facet));
  const in_folder = filters.folder ? [{ key: filters.folder, label: filters.folder.split('/').at(-1), title: `${filters.folder}: click to see all the folders`, count: summary.inputs, pressed: true, onClick: () => set({ folder: '' }) }] : [];
  const folders = [...in_folder, ...[...summary.folders].sort((a, b) => b.count - a.count).map(({ folder, name, count }) => ({ key: folder, label: `${name}/`, title: folder, count, onClick: () => set({ folder }) }))];
  const not_annotated = annotations.of - annotations.annotated;
  const checks = [
    (summary.missing_files > 0 || filters.missing) && { key: 'missing', icon: 'warning-sign', label: 'File missing', title: 'The server found their file missing: batches would fail on them', count: summary.missing_files, pressed: !!filters.missing, onClick: () => set({ missing: filters.missing ? '' : 'only' }) },
    (summary.never_run > 0 || filters.never_run) && { key: 'never', icon: 'circle', label: 'Never run', title: `No run of ${project} used them`, count: summary.never_run, pressed: filters.never_run, onClick: () => set({ never_run: filters.never_run ? '' : '1' }) },
  ].filter(Boolean);
  return <div className={busy ? styles.busy : undefined}>
    <div className={styles.facts}>
      {several_kinds && <Fact title="Kind of file">
        <Values rows={summary.kinds.map(({ kind, count }) => ({
          key: kind, icon: kinds[kind]?.icon ?? 'cube', label: kinds[kind]?.words ?? kind, count, pressed: filters.kind === kind, onClick: () => set({ kind: filters.kind === kind ? '' : kind }),
        }))}/>
      </Fact>}
      {(folders.length > 1 || filters.folder) && <Fact title="Folder"><Values rows={folders} more_words="more folders"/></Fact>}
      {shown_keys.map(facet => <MetadataFact key={facet.key} project={project} facet={facet} filters={filters} total={inputs} set={set}/>)}
      {summary.region_labels.length > 0 && <Fact title="Regions, by label">
        <Values rows={summary.region_labels.map(({ label, count }) => ({
          key: label, label, count, title: `${plural_number(count, 'region')} labeled ${label}, when the version was saved`, pressed: filters.region_label === label, onClick: () => set({ region_label: filters.region_label === label ? '' : label }),
        }))} more_words="more labels"/>
      </Fact>}
      <Fact title="Annotations" note={annotations.annotated > 0 && is_latest && <Link to={annotations_path(project, { collection: ref(collection), label: filters.label || undefined })} title="Each of them, on the Annotations page">see them</Link>}>
        {annotations.of > 0 && <div className={styles.meter} role="img" aria-label={`${annotations.annotated} of ${annotations.of} inputs are annotated`}><span style={{ width: `${100 * annotations.annotated / annotations.of}%` }}/></div>}
        <div className={styles.annotated}>
          <button type="button" className={styles.word} aria-pressed={filters.has_annotations} onClick={() => set({ has_annotations: filters.has_annotations ? '' : '1', without_annotations: '' })}>{annotations.annotated.toLocaleString('en')} annotated</button>
          {(not_annotated > 0 || filters.without_annotations) && <button type="button" className={styles.word} aria-pressed={filters.without_annotations} onClick={() => set({ without_annotations: filters.without_annotations ? '' : '1', has_annotations: '' })}>{not_annotated.toLocaleString('en')} not yet</button>}
        </div>
        <Values rows={annotations.labels.map(({ label, count }) => ({
          key: label, label, count, title: `${plural_number(count, 'input')} with an annotation labeled ${label}`, pressed: filters.label === label, onClick: () => set({ label: filters.label === label ? '' : label }),
        }))} more_words="more labels"/>
      </Fact>
      {checks.length > 0 && <Fact title="To check"><Values rows={checks}/></Fact>}
    </div>
    {(keys.length > shown_keys.length || all_facts || constant.length > 0 || unique.length > 0) && <p className={`${styles.footnote} ${Classes.TEXT_MUTED}`}>
      {(keys.length > shown_keys.length || all_facts) && <Button size="small" variant="minimal" icon={all_facts ? 'chevron-up' : 'chevron-down'} text={all_facts ? 'Less metadata' : `${plural_number(keys.length - shown_keys.length, 'more key')} of metadata`} onClick={() => setAllFacts(!all_facts)}/>}
      {constant.length > 0 && <span>The same for all: {constant.slice(0, 6).map(({ key, values }, i) => <span key={key}>{i > 0 && ', '}{key} <strong>{values[0]?.value}</strong></span>)}{constant.length > 6 && ` and ${constant.length - 6} more`}</span>}
      {unique.length > 0 && <span>Different for each: {unique.slice(0, 4).map(({ key }) => key).join(', ')}{unique.length > 4 && ` and ${unique.length - 4} more`}</span>}
    </p>}
  </div>;
};
