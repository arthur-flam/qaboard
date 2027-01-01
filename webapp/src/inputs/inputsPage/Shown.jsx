// The line above the inputs: how many there are, the filters that are on, what is hidden, selecting them all, their order
import { useQuery } from "@tanstack/react-query";
import { Button, Classes, HTMLSelect, Intent, Tag, Tooltip } from "@blueprintjs/core";

import {
  database_label, describe_meta, file_kinds, full_path, inputQuery, inputs_sorts, is_smart, kinds_words, max_collection_inputs, meta_sort, parse_meta_sort, sort_label, stringify_meta,
} from "../api";
import { date_kinds, describe_days } from "../dates";
import { SelectAll } from "../SelectAll";
import { middle } from "./Search";
import styles from "./page.module.css";

// "not on the server", in words
const not_on_server_why = 'In folders the QA-Board server doesn’t see, e.g. other people’s home folders: no thumbnails. Those in your own home folder are always shown.';

// The input a smart search looks like, by its name
const SimilarName = ({ project, id }) => {
  const { data } = useQuery(inputQuery(project, id));
  return data ? <span title={full_path(data)}>{middle(String(data.path ?? '').split('/').pop() || String(id), 32)}</span> : <>input {id}</>;
};

// Smart search ranks the inputs it has indexed: says how many of those that match aren't yet
const SmartNote = ({ smart }) => {
  if (!smart || smart.ranked >= smart.matches) return null;
  const left = smart.matches - smart.ranked;
  return <Tooltip content={`Smart search ranks the inputs the server indexed with ${smart.model}. It indexes the others in the background; those it can't make an image of (no file on the server, a format it doesn't read) are never ranked.`} placement="bottom">
    <span className={`${styles.why} ${Classes.TEXT_MUTED}`}>{left.toLocaleString('en')} {left === 1 ? 'match' : 'matches'} not indexed yet</span>
  </Tooltip>;
};

// The filters that are on, each with what takes it off. `asks`: the search box says what's asked already
const Filters = ({ project, filters, setFilters, asks, set_name }) => {
  // by their name in the filters
  const one = (name, icon, text, title, props) => filters[name] && <Tag minimal icon={icon} title={title} onRemove={() => setFilters({ [name]: '' })} {...props}>{text}</Tag>;
  return <>
    {!asks && one('ask', 'predictive-analysis', <>showing “{filters.ask}”</>, 'Ranked by smart search')}
    {!filters.ask && one('similar', 'predictive-analysis', <>like <SimilarName project={project} id={filters.similar}/></>, 'Ranked by how much they look like this input')}
    {one('folder', 'folder-close', middle(filters.folder, 40), `In ${filters.folder}`)}
    {one('database', 'database', database_label(filters.database), filters.database)}
    {one('kind', filters.kind?.includes(',') ? 'document' : file_kinds[filters.kind]?.icon, filters.kind && kinds_words(filters.kind.split(',')), 'Only these kinds of files, from their names')}
    {one('annotation_set', 'draw', set_name, 'Inputs with annotations in this set')}
    {one('label', 'tag', filters.label, 'Inputs with an annotation with this label')}
    {one('without_annotations', 'circle', 'without annotations', 'Inputs without annotations in the sets shown')}
    {one('has_annotations', 'draw', 'with annotations', 'Inputs with annotations in the sets shown')}
    {Object.entries(filters.meta).map(([key, filter]) => <Tag key={key} minimal icon="tag" onRemove={() => setFilters({ meta: stringify_meta({ ...filters.meta, [key]: [] }) })} title={describe_meta(key, filter)}>{describe_meta(key, filter)}</Tag>)}
    {date_kinds.map(({ kind, words }) => filters[kind] && <Tag key={kind} minimal icon="calendar" onRemove={() => setFilters({ [kind]: '' })}>{words} {describe_days(filters[kind])}</Tag>)}
  </>;
};

// Inputs left out by default: their file is missing, the server doesn't reach them. Those made from runs are shown, and can be the only ones
const Hidden = ({ counted, filters, setFilters, shared_paths }) => {
  const { missing = 0, offline = 0, from_runs = 0 } = counted ?? {};
  const words = n => n.toLocaleString('en');
  const offer = (icon, text, title, changes) => <Button variant="minimal" size="small" icon={icon} text={text} title={title} onClick={() => setFilters(changes)}/>;
  const shown = (icon, text, title, changes, props) => <Tag minimal icon={icon} title={title} onRemove={() => setFilters(changes)} {...props}>{text}</Tag>;
  return <>
    {filters.missing === 'only' && shown('search', 'file missing', 'Only the inputs whose file the server found missing', { missing: 'hide' }, { intent: Intent.WARNING })}
    {filters.missing === 'hide' && missing > 0 && offer('eye-off', `${words(missing)} hidden: file missing`, 'Their file was deleted (or moved): show them too', { missing: 'show' })}
    {filters.missing === 'show' && shown('eye-open', missing > 0 ? `with ${words(missing)} whose file is missing` : 'with those whose file is missing', 'Inputs whose file is missing are shown too', { missing: 'hide' })}
    {filters.unreachable === 'only' && shown('offline', 'not on the server', not_on_server_why, { unreachable: 'hide' })}
    {filters.unreachable === 'hide' && offline > 0 && offer('eye-off', `${words(offline)} hidden: not on the server`, `${not_on_server_why} Show them too`, { unreachable: 'show' })}
    {filters.unreachable === 'show' && shared_paths && shown('eye-open', offline > 0 ? `with ${words(offline)} not on the server` : 'with those not on the server', not_on_server_why, { unreachable: 'hide' })}
    {filters.origin === 'runs' && shown('export', 'from runs', "Only the inputs made from runs: runs' files exported as a collection", { origin: '' })}
    {!filters.origin && from_runs > 0 && offer('export', `${words(from_runs)} from runs`, "Show only the inputs made from runs: runs' files exported as a collection, each knows its run", { origin: 'runs' })}
  </>;
};

// By a key of the metadata too: `keys`, those that tell the inputs shown apart
const Sort = ({ sort, keys, onSort }) => {
  // the one of the link
  const sorted_by = parse_meta_sort(sort)?.key;
  const sort_keys = [...new Set([...keys, ...(sorted_by ? [sorted_by] : [])])];
  return <span className={styles.sort}>
    <span className={Classes.TEXT_MUTED}>Sort</span>
    <HTMLSelect aria-label="Sort by" minimal value={sort} onChange={e => onSort(e.target.value)} title={inputs_sorts.find(s => s.value === sort)?.title}>
      {inputs_sorts.map(({ value, label, title }) => <option key={value} value={value} title={title}>{label}</option>)}
      {sort_keys.length > 0 && <optgroup label="Metadata">
        {sort_keys.flatMap(key => [false, true].map(descending => <option key={meta_sort(key, descending)} value={meta_sort(key, descending)}>{sort_label(meta_sort(key, descending))}</option>))}
      </optgroup>}
    </HTMLSelect>
  </span>;
};

export const select_too_many = `A collection holds at most ${max_collection_inputs.toLocaleString('en')} inputs: narrow the filters to select every match.`;

// `counted`: the server's counts, null until it says. `count`: how many match, undefined while it isn't known. `selected`: useInputsSelection's. `onClear`: takes the filters off, if any
export const Shown = ({ project, filters, setFilters, counted, count, failed, asks, set_name, shared_paths, selected, sort_keys, onClear }) => <div className={styles.shown} aria-live="polite">
  {failed ? null : count === undefined ? <span className={Classes.SKELETON}>1,000 inputs</span>
    : <span><strong className={styles.total}>{count.toLocaleString('en')}</strong> <span className={Classes.TEXT_MUTED}>input{count === 1 ? '' : 's'}{onClear ? count === 1 ? ' matches' : ' match' : ''}</span></span>}
  {is_smart(filters) && <SmartNote smart={counted?.smart}/>}
  <Filters project={project} filters={filters} setFilters={setFilters} asks={asks} set_name={set_name}/>
  <Hidden counted={counted} filters={filters} setFilters={setFilters} shared_paths={shared_paths}/>
  {!!onClear && <Button variant="minimal" size="small" icon="filter-remove" text="Clear filters" onClick={onClear}/>}
  {!failed && count > 0 && !!counted && !selected.is_all && selected.count === 0 && <SelectAll size="small" count={count} onSelect={selected.selectAll} loading={selected.selecting > 0} too_many={selected.too_many && select_too_many}/>}
  {is_smart(filters) ? <span className={`${styles.sort} ${Classes.TEXT_MUTED}`}>The most similar first</span> : <Sort sort={filters.sort} keys={sort_keys} onSort={sort => setFilters({ sort })}/>}
</div>;
