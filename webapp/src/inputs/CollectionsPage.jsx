// /<project>/collections, "Collections" in the sidebar, next to "Inputs": the collections the project can use (its own and
// its parent projects'), to search and open. ?q=&sort=changed|ran|size|name&archived=1. Pinned and favorites first, then by folder
// ("night/hard" is in "night"), or a flat list when sorted (collections/order.js). Collections are made from inputs: "New collection"
// says how, and links to the Inputs page. When the project has none yet: what they're for.
import { useState } from "react";
import { Button, Classes, HTMLSelect, Icon, InputGroup, Intent, SegmentedControl, Switch } from "@blueprintjs/core";

import { Link } from "../routing/router";
import { CodeBlock } from "../components/CodeBlock";
import { useSelected, updateSelected } from "../routing/selection";
import { useUser } from "../hooks/server";
import { useUrlText } from "../hooks/useUrlText";
import { usePageTitle, join_title, project_name } from "../routing/pageTitle";
import { usePrefsStore } from "../stores/prefs";
import { collection_path, collection_ref, inputs_path, python_snippet, yaml_snippet } from "./api";
import { useCollections, useCollectionActions } from "./hooks";
import { collections_icon } from "./icons";
import { Page, who_can_create } from "./InputsPage";
import { ViewError, NonIdealState } from "../components/states";
import { Callout } from "../components/headings";
import { Covers, Table } from "./collections/List";
import { RenameDialog } from "./collections/RenameDialog";
import { search_collections, sections_of, sorts } from "./collections/order";
import { plural_number } from "../utils/plural";
import styles from "./collections/index.module.css";

const is_inherited = (c, project) => c.inherited ?? (!!c.project && c.project !== project);

// No collections yet: what they are for, and how to make one
export const EmptyCollections = ({ project, inherited = [], archived_count = 0, onShowArchived }) => <div className={styles.empty}>
  <div>
    <Icon icon={collections_icon} size={40} className={Classes.TEXT_MUTED}/>
    <h1 className={Classes.HEADING}>No collections in {project} yet</h1>
    <p className={Classes.TEXT_MUTED}>
      A collection is a named list of inputs, like your release tests or the hard cases at night. Save it once: every batch, script
      and teammate then runs on the same inputs. Changing it makes a new version, and older ones never change. (Labels and boxes on inputs are annotations: they're in sets.)
    </p>
    <Link to={inputs_path(project)}><Button intent={Intent.PRIMARY} icon="media" text="Select inputs"/></Link>
  </div>
  <ol className={styles.steps}>
    <li>
      <h2>1. Select inputs</h2>
      <p className={Classes.TEXT_MUTED}>On the <Link to={inputs_path(project)}>Inputs</Link> page: search, filter by folder or metadata, tick those you want, or all that match.</p>
    </li>
    <li>
      <h2>2. Save them as a collection</h2>
      <p className={Classes.TEXT_MUTED}>Give it a name, <code>night/hard-cases</code> goes in the folder <code>night</code>. Say what it's for: others will read it.</p>
    </li>
    <li>
      <h2>3. Run on it</h2>
      <CodeBlock language="yaml" code={yaml_snippet('night/hard-cases@1', 'night/hard-cases')}/>
      <CodeBlock language="python" code={python_snippet('night/hard-cases@1', { project })}/>
    </li>
  </ol>
  {inherited.length > 0 && <Callout icon="folder-shared" intent={Intent.PRIMARY}>
    <strong>Collections of {inherited[0].project}</strong>, a parent project, are already available here:{' '}
    {inherited.slice(0, 3).map((c, i) => <span key={c.id}>{i > 0 && ', '}<Link to={collection_path(project, c)}><code>{collection_ref(c)}</code></Link></span>)}
    {inherited.length > 3 && ` and ${inherited.length - 3} more`}.
  </Callout>}
  {archived_count > 0 && <p className={Classes.TEXT_MUTED} style={{ textAlign: 'center', margin: 0 }}>
    {plural_number(archived_count, 'collection')} {archived_count === 1 ? 'is' : 'are'} archived. <Button size="small" variant="minimal" text={archived_count === 1 ? 'Show it' : 'Show them'} onClick={onShowArchived}/>
  </p>}
</div>;

// Collections are made from inputs: how, with a link to the Inputs page
const NewCollection = ({ project, can_create, onClose }) => <Callout intent={Intent.PRIMARY} icon="info-sign" title="New collection" role="region" aria-label="New collection">
  <p>
    A collection is made from inputs: on the <strong>Inputs</strong> page, search or pick a folder, select inputs, then <strong>Save as collection</strong>.
    {' '}To change one, open it and add or remove inputs: that saves a new version.
  </p>
  {can_create === false && <p>{who_can_create}</p>}
  <div style={{ display: 'flex', gap: 8 }}>
    <Link to={inputs_path(project)}><Button intent={Intent.PRIMARY} icon="media" text="Select inputs"/></Link>
    <Button variant="minimal" text="Close" onClick={onClose}/>
  </div>
</Callout>;

const url_defaults = { q: '', sort: '', archived: '' };

const CollectionsPage = () => {
  const { project, query } = useSelected();
  const user = useUser();
  usePageTitle(join_title('Collections', project_name(project)));
  const set = (changes, options) => updateSelected(changes, { defaults: url_defaults, replace: true, ...options });
  const archived = query.archived === '1';
  const q = typeof query.q === 'string' ? query.q : '';
  const [search, onSearch] = useUrlText(q, value => set({ q: value }), 200);
  const sort = Object.hasOwn(sorts, query.sort ?? '') ? query.sort ?? '' : '';
  const view = usePrefsStore(state => state.collectionsView);
  const setView = usePrefsStore(state => state.setCollectionsView);
  const [explain_new, setExplainNew] = useState(false);
  const [renamed, setRenamed] = useState(null);
  const { list, isPending, error, refetch, can_create, archived_count } = useCollections(project, { archived, covers: 4 });
  // archived ones are left out: when some match too, people hear of it
  const looks_in_archived = search.trim().length > 0 && !archived && archived_count !== 0;
  const with_archived = useCollections(looks_in_archived ? project : undefined, { archived: true });
  const actions = useCollectionActions(project);
  if (error) return <Page><ViewError level={1} error={error} refetch={refetch} what="the collections"/></Page>;
  if (isPending) return <Page aria-busy="true">
    <h1 className={`${Classes.HEADING} ${Classes.SKELETON}`}>Collections</h1>
    <p className={Classes.SKELETON}>Loading the collections</p>
    <ul className={styles.cards}>{Array.from({ length: 8 }, (_, i) => <li key={i} className={`${styles.card} ${Classes.SKELETON}`} style={{ height: 232 }}/>)}</ul>
  </Page>;
  const inherited = list.filter(c => is_inherited(c, project));
  if (list.length === inherited.length && !archived) return <Page><EmptyCollections project={project} inherited={inherited} archived_count={archived_count ?? 0} onShowArchived={() => set({ archived: '1' })}/></Page>;
  // what people typed filters at once, its address follows
  const is_searching = search.trim().length > 0;
  const matching = is_searching ? search_collections(list, search, sort) : list;
  const archived_matches = looks_in_archived ? search_collections(with_archived.list.filter(c => c.archived), search).length : 0;
  const show_archived = archived_matches > 0 && <span className={Classes.TEXT_MUTED} role="status">
    {archived_matches} archived {archived_matches === 1 ? 'matches' : 'match'}: <button type="button" className={styles.word} onClick={() => set({ archived: '1' })}>show {archived_matches === 1 ? 'it' : 'them'}</button>
  </span>;
  const props = {
    project, actions, is_logged: !!user?.is_logged, onRename: setRenamed, expand: is_searching, search: is_searching ? search : '',
    sections: is_searching ? [{ key: 'all', title: null, collections: matching }] : sections_of(matching, project, sort),
  };
  return <Page>
    <header className={styles.head}>
      <div style={{ marginRight: 'auto' }}>
        <h1 className={Classes.HEADING} style={{ margin: 0 }}><Icon icon={collections_icon} size={20}/>Collections</h1>
        <p className={`${styles.lede} ${Classes.TEXT_MUTED}`}>
          Named, versioned lists of <Link to={inputs_path(project)}>inputs</Link> that batches and scripts run on: those of {project} and of its parent projects.
        </p>
      </div>
      <Button icon="add" intent={Intent.PRIMARY} text="New collection" aria-expanded={explain_new} onClick={() => setExplainNew(!explain_new)}/>
    </header>
    {explain_new && <NewCollection project={project} can_create={can_create} onClose={() => setExplainNew(false)}/>}
    <div className={styles.toolbar}>
      <InputGroup type="search" leftIcon="search" placeholder={`Search ${plural_number(list.length, 'collection')}`} aria-label="Search collections" value={search} onChange={onSearch} className={styles.search}/>
      <label className={styles.sort}>
        <span className={Classes.TEXT_MUTED}>Sort</span>
        <HTMLSelect value={sort} onChange={event => set({ sort: event.target.value })} options={Object.entries(sorts).map(([value, label]) => ({ value, label: value === '' && is_searching ? 'Best match' : label }))}/>
      </label>
      {is_searching && <span className={Classes.TEXT_MUTED} role="status">{plural_number(matching.length, 'match', 'matches')}</span>}
      {matching.length > 0 && show_archived}
      <span style={{ flex: 1 }}/>
      {(archived || archived_count === null || archived_count > 0) && <Switch role="switch" aria-checked={archived} checked={archived} onChange={() => set({ archived: archived ? '' : '1' })} label={archived_count ? `Show the ${archived_count} archived` : 'Show archived'} style={{ margin: 0 }}/>}
      <SegmentedControl
        size="small" aria-label="How they show" value={view} onValueChange={setView}
        options={[{ value: 'covers', label: 'Covers', icon: 'grid-view' }, { value: 'list', label: 'List', icon: 'th-list' }]}
      />
    </div>
    {matching.length === 0
      ? <NonIdealState icon="search" title="No collection matches" description={is_searching ? <>Nothing matches “{search}”{looks_in_archived ? ', among those not archived' : ''}. {show_archived}</> : undefined} action={is_searching ? <Button text="Clear the search" onClick={() => onSearch('')}/> : undefined}/>
      : view === 'list' ? <Table {...props} sort={sort} onSort={value => set({ sort: value })}/> : <Covers {...props}/>}
    {renamed && <RenameDialog project={project} collection={renamed} onClose={() => setRenamed(null)}/>}
  </Page>;
};

export default CollectionsPage;
