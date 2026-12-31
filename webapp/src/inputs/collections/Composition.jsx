// What's in a version, before its inputs are listed: how many of each kind, where, what their metadata says, who annotated them, what to check.
// Each number filters the page (filters.js): the inputs below, and the other numbers. A fact is counted without its own filter: its other
// values stay there to switch to (backend/backend/inputs/collection_contents.py).
// Facts, their values and their order are those of the whole version (`whole`): filters only change the counts (`summary`), and what's
// left empty is dimmed. What people click next is still where they saw it.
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
import { in_the_gallery, kinds, toggled_range, toggled_value } from "./filters";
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

// Values and how many inputs have each, a bar behind: of the most in the list, in the whole version. `rows`: [{key, label, title, of, count, pressed,
// onClick, icon}], `of`: how many without filters. No `count`: not among the most common that the server sent
const Values = ({ rows, more_words = 'more' }) => {
  const [all, setAll] = useState(false);
  const most = Math.max(1, ...rows.map(row => row.of ?? row.count ?? 0));
  // those that filter stay in view
  const shown = all || rows.length <= rows_shown + 1 ? rows : rows.filter((row, i) => i < rows_shown || row.pressed);
  return <ul className={all ? styles.all_values : undefined}>
    {shown.map(row => <li key={row.key}>
      <button
        type="button" className={styles.value} aria-pressed={!!row.pressed} title={row.title} style={{ '--share': `${100 * (row.count ?? 0) / most}%`, paddingLeft: row.inside ? 18 : undefined }}
        disabled={row.count === 0 && !row.pressed} onClick={row.onClick}
      >
        {row.icon && <Icon icon={row.icon} size={12} className={Classes.TEXT_MUTED}/>}
        <span className={styles.value_name}>{row.label}</span>
        <span className={`${styles.value_count} ${Classes.TEXT_MUTED}`}>{row.count?.toLocaleString('en')}</span>
      </button>
    </li>)}
    {(all || shown.length < rows.length) && <li><button type="button" className={styles.more} onClick={() => setAll(!all)}>{all ? 'fewer' : `${rows.length - shown.length} ${more_words}`}</button></li>}
  </ul>;
};

// how many of a list of {[key]: value, count} have a value, `key` is its name. A list the server cut doesn't say of the others: undefined
const count_of = (list, key, value, is_cut = false) => list?.find(row => row[key] === value)?.count ?? (is_cut ? undefined : 0);

// Numbers: how many inputs in each range, a click keeps them. `facet`: the whole version's. `counted`: the same, of what filters keep: it has the
// same bins, or none when no input is left
const Histogram = ({ facet, counted, filter, scale: scale_name, onRange }) => {
  const scale = scale_of(facet, scale_name);
  const bins = scale.histogram;
  const now = scale.kind === 'log' ? counted?.log_histogram : counted?.histogram;
  const most = Math.max(1, ...bins.map(bin => bin.count));
  const range = is_range(filter) ? filter : null;
  return <div>
    <div className={styles.bins} role="group" aria-label={`${facet.key}, how many inputs by value${scale.kind === 'log' ? ', on a log scale' : ''}`}>
      {bins.map((bin, i) => {
        const { min, max } = bin_range(facet, bin, i === bins.length - 1);
        const count = now?.[i]?.count ?? 0;
        const kept = !range || (max >= (range.min ?? -Infinity) && min <= (range.max ?? Infinity));
        const words = `${min === max ? format_number(min) : `${format_number(min)} to ${format_number(max)}`}: ${plural_number(count, 'input')}`;
        return <button key={bin.start} type="button" className={styles.bin} data-out={!kept || undefined} disabled={count === 0 && !(range && kept)} title={words} aria-label={words} aria-pressed={!!range && kept} onClick={() => onRange({ min, max })}>
          <span style={{ height: count ? `${Math.max(8, 100 * count / most)}%` : 0 }}/>
        </button>;
      })}
    </div>
    <div className={`${styles.axis} ${Classes.TEXT_MUTED}`}><span>{format_number(facet.min)}</span>{scale.kind === 'log' && <span>log</span>}<span>{format_number(facet.max)}</span></div>
  </div>;
};

const MetadataFact = ({ project, facet, counted, filters, total, set }) => {
  const filter = filters.meta[facet.key];
  const chosen = usePrefsStore(state => state.metadataScales?.[project ?? '']?.[facet.key]);
  const without = total - (counted?.count ?? 0);
  const note = without > 0 ? `${without.toLocaleString('en')} without` : null;
  if (facet_kind(facet, filter) === 'range' && facet.histogram?.length) return <Fact title={facet.key} note={note}>
    <Histogram facet={facet} counted={counted} filter={filter} scale={can_log(facet) ? chosen ?? guess_scale(facet) : 'linear'} onRange={range => set(toggled_range(filters, facet.key, range))}/>
  </Fact>;
  const kept = Array.isArray(filter) ? filter : [];
  // numbers in their order: 1, 2, 3
  const values = facet.type === 'number' ? [...facet.values].sort((a, b) => Number(a.value) - Number(b.value)) : facet.values;
  const is_cut = !!counted && counted.distinct > counted.values.length;
  return <Fact title={facet.key} note={note}>
    <Values rows={[...values, ...kept.filter(value => !values.some(v => v.value === value)).map(value => ({ value, count: 0 }))].map(({ value, count }) => ({
      key: value, label: value_label(facet, value), title: value, of: count, count: count_of(counted?.values, 'value', value, is_cut), pressed: kept.includes(value), onClick: () => set(toggled_value(filters, facet.key, value)),
    }))}/>
    {facet.distinct > facet.values.length && <p className={Classes.TEXT_MUTED}>and {(facet.distinct - facet.values.length).toLocaleString('en')} rarer values</p>}
  </Fact>;
};

const useful = (facet, filters) => !!filters.meta[facet.key] || (facet.distinct > 1 && !is_unique(facet));

// The folders right under the one all inputs are in, then those in the folder that filters. `counted`: with the other filters, not the folder's
const folder_rows = ({ whole, counted, summary, folder: chosen, set }) => {
  const toggle = folder => set({ folder: folder === chosen ? '' : folder });
  const is_top = whole.folders.some(({ folder }) => folder === chosen);
  return [
    ...[...whole.folders].sort((a, b) => b.count - a.count).map(({ folder, name, count }) => ({
      key: folder, label: `${name}/`, title: folder, of: count, count: count_of(counted.folders, 'folder', folder), pressed: folder === chosen, onClick: () => toggle(folder),
    })),
    ...(chosen && !is_top ? [{ key: chosen, label: `${chosen.split('/').at(-1)}/`, title: chosen, count: summary.inputs, pressed: true, onClick: () => toggle(chosen) }] : []),
    ...(chosen ? summary.folders.filter(({ folder }) => folder.startsWith(`${chosen}/`)).map(({ folder, name, count }) => ({
      key: folder, label: `${chosen.split('/').at(-1)}/${name}/`, title: folder, count, inside: true, onClick: () => toggle(folder),
    })) : []),
  ];
};

// `whole`: the version's summary, `summary`: of what the filters keep, `without_folder`: with the filters but the folder's. The same one without filters
export const Composition = ({ project, collection, is_latest, whole, summary, without_folder, filters, set, error, refetch, busy }) => {
  const [all_facts, setAllFacts] = useState(false);
  if (error) return <QueryError error={error} refetch={refetch} what="what's in it" compact/>;
  if (!summary || !whole) return <div className={`${styles.facts} ${styles.facts_loading}`} aria-busy="true" aria-label="Counting what's in it">
    {Array.from({ length: 4 }, (_, i) => <section key={i} className={styles.fact}><h3 className={Classes.SKELETON}>Counting</h3>{Array.from({ length: 4 }, (_, j) => <p key={j} className={Classes.SKELETON}>value</p>)}</section>)}
  </div>;
  const { annotations } = summary;
  // the keys most inputs have say the most of what's in it: the server lists them first
  const keys = whole.metadata.filter(facet => useful(facet, filters));
  const shown_keys = all_facts ? keys : keys.filter((facet, i) => (i < facts_shown && facet.count >= least_share * whole.inputs) || filters.meta[facet.key]);
  const constant = whole.metadata.filter(facet => !filters.meta[facet.key] && facet.distinct === 1 && facet.count === whole.inputs);
  const unique = whole.metadata.filter(facet => !filters.meta[facet.key] && is_unique(facet));
  const folders = folder_rows({ whole, counted: without_folder ?? summary, summary, folder: filters.folder, set });
  const not_annotated = annotations.of - annotations.annotated;
  const checks = [
    (whole.missing_files > 0 || filters.missing) && { key: 'missing', icon: 'warning-sign', label: 'File missing', title: 'The server found their file missing: batches would fail on them', of: whole.missing_files, count: summary.missing_files, pressed: !!filters.missing, onClick: () => set({ missing: filters.missing ? '' : 'only' }) },
    (whole.never_run > 0 || filters.never_run) && { key: 'never', icon: 'circle', label: 'Never run', title: `No run of ${project} used them`, of: whole.never_run, count: summary.never_run, pressed: filters.never_run, onClick: () => set({ never_run: filters.never_run ? '' : '1' }) },
  ].filter(Boolean);
  const gallery = in_the_gallery(filters);
  return <div className={busy ? styles.busy : undefined}>
    <div className={styles.facts}>
      {(whole.kinds.length > 1 || filters.kind) && <Fact title="Kind of file">
        <Values rows={whole.kinds.map(({ kind, count }) => ({
          key: kind, icon: kinds[kind]?.icon ?? 'cube', label: kinds[kind]?.words ?? kind, of: count, count: count_of(summary.kinds, 'kind', kind), pressed: filters.kind === kind, onClick: () => set({ kind: filters.kind === kind ? '' : kind }),
        }))}/>
      </Fact>}
      {(whole.folders.length > 1 || filters.folder) && <Fact title="Folder"><Values rows={folders} more_words="more folders"/></Fact>}
      {shown_keys.map(facet => <MetadataFact
        key={facet.key} project={project} facet={facet} counted={summary.metadata.find(other => other.key === facet.key)} filters={filters} total={summary.inputs} set={set}
      />)}
      {whole.region_labels.length > 0 && <Fact title="Regions, by label">
        <Values rows={whole.region_labels.map(({ label, count: of }) => {
          const count = count_of(summary.region_labels, 'label', label);
          return { key: label, label, of, count, title: `${plural_number(count, 'region')} labeled ${label}, when the version was saved`, pressed: filters.region_label === label, onClick: () => set({ region_label: filters.region_label === label ? '' : label }) };
        })} more_words="more labels"/>
      </Fact>}
      <Fact title="Annotations" note={whole.annotations.annotated > 0 && is_latest && <Link to={annotations_path(project, { collection: ref(collection), ...gallery.query })} title={`Each of them, on the Annotations page${gallery.left_out.length > 0 ? `. It doesn't filter by ${gallery.left_out.join(', ')}` : ''}`}>{gallery.left_out.length > 0 ? 'see them all' : 'see them'}</Link>}>
        {whole.annotations.of > 0 && <div className={styles.meter} role="img" aria-label={`${annotations.annotated} of ${annotations.of} inputs are annotated`}><span style={{ width: `${100 * annotations.annotated / Math.max(1, annotations.of)}%` }}/></div>}
        <div className={styles.annotated}>
          <button type="button" className={styles.word} aria-pressed={filters.has_annotations} onClick={() => set({ has_annotations: filters.has_annotations ? '' : '1', without_annotations: '' })}>{annotations.annotated.toLocaleString('en')} annotated</button>
          {(whole.annotations.of > whole.annotations.annotated || filters.without_annotations) && <button type="button" className={styles.word} aria-pressed={filters.without_annotations} onClick={() => set({ without_annotations: filters.without_annotations ? '' : '1', has_annotations: '' })}>{not_annotated.toLocaleString('en')} not yet</button>}
        </div>
        <Values rows={whole.annotations.labels.map(({ label, count: of }) => {
          const count = count_of(annotations.labels, 'label', label);
          return { key: label, label, of, count, title: `${plural_number(count, 'input')} with an annotation labeled ${label}`, pressed: filters.label === label, onClick: () => set({ label: filters.label === label ? '' : label }) };
        })} more_words="more labels"/>
      </Fact>
      {checks.length > 0 && <Fact title="To check"><Values rows={checks}/></Fact>}
    </div>
    {(keys.length > shown_keys.length || all_facts || constant.length > 0 || unique.length > 0 || whole.regions > 0) && <p className={`${styles.footnote} ${Classes.TEXT_MUTED}`}>
      {(keys.length > shown_keys.length || all_facts) && <Button size="small" variant="minimal" icon={all_facts ? 'chevron-up' : 'chevron-down'} text={all_facts ? 'Less metadata' : `${plural_number(keys.length - shown_keys.length, 'more key')} of metadata`} onClick={() => setAllFacts(!all_facts)}/>}
      {whole.regions > 0 && <span>Bars count inputs, once each even with several regions.</span>}
      {constant.length > 0 && <span>The same for all: {constant.slice(0, 6).map(({ key, values }, i) => <span key={key}>{i > 0 && ', '}{key} <strong>{values[0]?.value}</strong></span>)}{constant.length > 6 && ` and ${constant.length - 6} more`}</span>}
      {unique.length > 0 && <span>Different for each: {unique.slice(0, 4).map(({ key }) => key).join(', ')}{unique.length > 4 && ` and ${unique.length - 4} more`}</span>}
    </p>}
  </div>;
};
