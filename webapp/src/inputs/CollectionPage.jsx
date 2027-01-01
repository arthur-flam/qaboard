// /<project>/collections/<id>: what a collection has, its inputs, who runs on it, its versions, and how to run on it. The parts are in collections/.
//   ?version=<n>: an older version (the latest by default), ?q=&folder=&kind=...: which of its inputs (collections/filters.js),
//   ?tab=yaml|python|shell: "How to run on it", ?compare=2..4: two versions, ?input=<path>&region=<x,y,w,h, or 12.4-15s>: the viewer (address.js)
// Editing removes inputs, or adds some from the Inputs page (?add_to=<id>), then saves the next version: older
// versions never change (collections/useCollectionEditing.js). What isn't saved is a draft, that goes with people to the Inputs page; anywhere else,
// they're asked first.
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Classes, Intent } from "@blueprintjs/core";

import { errorMessage } from "../api/http";
import { Link, useRouter } from "../routing/router";
import { useSelected, updateSelected } from "../routing/selection";
import { useUrlText } from "../hooks/useUrlText";
import { useUser } from "../hooks/server";
import { usePageTitle, join_title, project_name } from "../routing/pageTitle";
import { toaster } from "../toaster";
import {
  collectionQuery, collectionInputsQuery, collectionSummaryQuery, collection_ref, collection_path, collections_index_path, pretty_name,
  member_of, members_words, input_name, fetchNextInCollection, full_path,
} from "./api";
import { useCollections, useCollectionActions } from "./hooks";
import { PageNotices } from "./PageNotices";
import { usePagedInputs } from "./usePaged";
import { InputGrid, missing_badge, crop_badge, region_name } from "./InputGrid";
import { empty_selection } from "./gridSelection";
import { usePreloadedViewer } from "./preload";
import { input_address, no_input } from "./address";
import { NoSuchInput } from "./opened";
import { ChangedRegions, said_not_updated, said_updated, useChangedRegions } from "./CollectionChanges";
import { Badges, Page, SkipTo, Word, annotations_badge, has_badges } from "./page";
import { CopyPathButtons } from "./CopyPaths";
import { AddToCollectionDialog, SaveCollectionDialog } from "./CollectionDialogs";
import { SelectAll } from "./SelectAll";
import { CollectionMenu, SelectionBar } from "./SelectionBar";
import { ListViewer, useListViewer } from "./useListViewer";
import { focus_grid } from "./useTileGrid";
import { CannotShow, ViewError, NonIdealState } from "../components/states";
import { parse_ref } from '../publicIds';
import { Callout } from "../components/headings";
import { plural_number } from "../utils/plural";
import { CompareDialog, parse_compare } from "./collections/Compare";
import { Composition, checks_of } from "./collections/Composition";
import { Breadcrumb, Header, version_words } from "./collections/Header";
import { MemberPicture } from "./collections/MemberPicture";
import { RenameDialog } from "./collections/RenameDialog";
import { RunOnIt, run_tabs } from "./collections/RunOnIt";
import { RunsOnIt, RunsWords } from "./collections/RunsOnIt";
import { Toolbar } from "./collections/Toolbar";
import { Versions } from "./collections/Versions";
import { LeaveAlert } from "./collections/Unsaved";
import { ConflictAlert, EditBar } from "./collections/EditBar";
import { useCollectionEditing } from "./collections/useCollectionEditing";
import { useMembersSelection } from "./collections/useMembersSelection";
import { filters_from_query, filters_params, filters_words, no_filters } from "./collections/filters";
import styles from "./collections/page.module.css";

// A member's badges: a region of its input (a crop), its annotations (not on a region: they're counted on the whole input), its file missing
const member_badges = changed_badge => input => {
  const badges = [crop_badge(input), changed_badge(input), !input.region && annotations_badge(input), missing_badge(input)];
  return has_badges(badges) ? <Badges of={badges}/> : null;
};
const url_defaults = { ...no_filters, ...no_input, tab: '', version: '', compare: '' };

// Why we can't show a collection. Nothing else shows: it's the page's title
const Problem = ({ error, status, refetch, project }) => <CannotShow
  level={1}
  error={error}
  status={status}
  refetch={refetch}
  kind="collection"
  hint="It may have been deleted, or it's in another project. Or it's someone's personal one: ask them to share it with the project."
  ask="the collection's owners"
  list={{ to: collections_index_path(project), text: 'All collections' }}
/>;

const CollectionPage = () => {
  const { project, query } = useSelected();
  const { match } = useRouter();
  const user = useUser();
  const queryClient = useQueryClient();
  // its public id, or integer id (links from before public ids)
  const id = parse_ref(match.params.collection_id);
  const version_param = /^\d+$/.test(query.version ?? '') ? Number(query.version) : null;
  const tab = run_tabs.includes(query.tab) ? query.tab : null;
  const set = (changes, options) => updateSelected(changes, { defaults: url_defaults, ...options });
  const filters = filters_from_query(query);
  const params = filters_params(filters);
  const is_filtered = Object.keys(params).length > 0;
  const filter = changes => set({ ...no_input, ...changes }, { replace: true });
  const [search, onSearch] = useUrlText(typeof query.q === 'string' ? query.q : '', q => set({ q }, { replace: true }), 300);

  const { data: collection, error, isPending, refetch } = useQuery(collectionQuery(id, version_param, project));
  const { my_groups, can_share, can_create } = useCollections(project);
  const actions = useCollectionActions(project);
  const version = version_param ?? collection?.version?.version ?? collection?.latest_version;
  const paged = usePagedInputs({ ...collectionInputsQuery(id, version_param, { ...params, project }), placeholderData: (previous, last) => last?.queryKey[1] === String(id) ? previous : undefined });
  // counted apart: the page doesn't wait for it
  const summary = useQuery(collectionSummaryQuery(id, version_param, { ...params, project }));
  // without filters, for what doesn't move as people filter: the same request when there are none
  const whole = useQuery(collectionSummaryQuery(id, version_param, { project }));
  const without_folder = useQuery(collectionSummaryQuery(id, version_param, { ...params, folder: undefined, project }));

  const viewer = useListViewer({ project, query, paged, write: set, defaults: url_defaults });
  const viewing = viewer.is_open;
  // what was annotated meanwhile: the list stayed as it was under the viewer (useAnnotations.js)
  useEffect(() => viewing ? () => {
    for (const kind of ['collection-inputs', 'collection-summary']) queryClient.refetchQueries({ queryKey: [kind, String(id)], type: 'active', stale: true });
  } : undefined, [viewing, id, queryClient]);
  const preload = usePreloadedViewer(project, paged.count > 0);
  usePageTitle(join_title(viewer.input && input_name(viewer.input), collection ? pretty_name(collection.name) : 'Collection', project_name(project)));

  const picked = useMembersSelection({ project, id, version, params, loaded: paged.loaded, count: paged.count });
  const { selection, setSelection, selected, selectAll } = picked;
  const [dialog, setDialog] = useState(null);
  const [renaming, setRenaming] = useState(false);
  const [finding, setFinding] = useState(false);
  const grid = useRef(null), edit_button = useRef(null), edit_bar = useRef(null), about = useRef(null);
  // regions as they were saved, while their annotations go on: only the latest version is updated
  const changed_regions = useChangedRegions(collection, project, { enabled: version === collection?.latest_version });
  const edits = useCollectionEditing({ project, collection, version, version_param, selection, setSelection, actions, showLatest: () => set({ version: '' }) });
  const { editing, removed, adding } = edits;

  if (id === null) return <Page><Problem status={404} project={project}/></Page>;
  if (error) return <Page><Problem error={error} refetch={refetch} project={project}/></Page>;
  if (isPending || !collection) return <Page aria-busy="true">
    <h1 className={`${Classes.HEADING} ${Classes.SKELETON}`}>Loading the collection</h1>
    <p className={Classes.SKELETON}>Its versions and inputs</p>
    <Composition/>
    <InputGrid project={project} count={12} item_at={() => undefined} label="Loading the inputs"/>
  </Page>;

  const name = pretty_name(collection.name);
  const latest = collection.latest_version;
  const is_latest = version === latest;
  const versions = [...(collection.versions ?? [])].sort((a, b) => b.version - a.version);
  const shown_version = collection.version ?? versions.find(v => v.version === version) ?? {};
  const can_write = user.is_logged && collection.can_edit !== false;
  const comparing = parse_compare(query.compare, latest);
  const annotations = summary.data?.annotations;
  const missing = paged.first?.missing ?? 0;
  // the notes of what's made from the selection
  const filtered_by = filters_words(filters);
  const provenance = `From ${collection_ref(collection, version)}${filtered_by ? `: ${filtered_by}` : ''}`;

  const updateRegions = async () => {
    try {
      said_updated(collection, await actions.save(collection, { base_version: latest, update_regions: true }));
    } catch (error) {
      said_not_updated(collection, error);
      actions.refresh(collection);
    }
  };
  // the version's inputs without annotations, from the first one: next goes to the next to annotate
  const annotate = async () => {
    setFinding(true);
    try {
      const input = await fetchNextInCollection(project, id, { ...params, has_annotations: undefined, label: undefined, version: version_param ?? undefined });
      if (!input) toaster.show({ message: 'All of them have annotations.', intent: Intent.SUCCESS, icon: 'tick' });
      else set({ without_annotations: '1', has_annotations: '', label: '', ...input_address(input), region: '', annotation: '' });
    } catch (failure) {
      toaster.show({ message: `Could not find the next input: ${errorMessage(failure)}`, intent: Intent.DANGER, icon: 'error' });
    } finally {
      setFinding(false);
    }
  };
  // the focus goes where people go on
  const focus_next = ref => requestAnimationFrame(() => ref.current?.focus({ preventScroll: true }));
  const startEditing = () => { edits.start(); focus_next(edit_bar); };
  const cancelEditing = () => { edits.cancel(); focus_next(edit_button); };
  const deselect = () => { setSelection(empty_selection); focus_grid(grid); };
  const showVersion = v => set({ version: v === latest ? '' : String(v), ...no_input });
  const showHowToRun = () => set({ tab: 'yaml' }, { replace: true });
  const showAbout = () => { about.current?.scrollIntoView({ block: 'start' }); about.current?.focus({ preventScroll: true }); };
  const select_all = selected.length < paged.count && !paged.isPending && !paged.isPlaceholderData && <SelectAll count={paged.count} onSelect={selectAll} loading={picked.selecting}/>;

  return <Page aria-labelledby="collection-title">
    <Breadcrumb project={project} name={collection.name}/>
    <Header
      project={project} collection={collection} versions={versions} version={version} shown={shown_version} checks={checks_of({ project, whole: whole.data, filters, set: filter })}
      filters={filters} params={params} my_groups={my_groups} can_write={can_write} can_share={can_share} actions={actions}
      onVersion={showVersion} onUse={showHowToRun} onRename={setRenaming}
      onAnnotate={annotate} to_annotate={annotations ? annotations.of - annotations.annotated : undefined} finding={finding} onEdit={startEditing} editing={!!editing} edit_button={edit_button}
    />

    {viewer.missing && <NoSuchInput query={query} onClose={viewer.close}/>}
    {collection.archived && <Callout intent={Intent.WARNING} icon="archive" compact>
      Archived: it's hidden from lists, and still works in code and batch files.{' '}
      {can_write && <Button size="small" variant="minimal" text="Unarchive" onClick={() => actions.setArchived(collection, false).catch(() => {})}/>}
    </Callout>}
    {!is_latest && <Callout intent={Intent.PRIMARY} icon="history" compact>
      You're looking at <strong>@{version}</strong>. The latest version is <Link to={collection_path(project, collection)}>@{latest}</Link>:{' '}
      <Word onClick={() => set({ compare: `${version}..${latest}` })}>what changed since</Word>.
      {editing && <> Saving makes <strong>@{latest + 1}</strong> from @{version}'s inputs.</>}
    </Callout>}
    {paged.count > 0 && <SkipTo what="inputs" onSkip={() => focus_grid(grid)}/>}
    <RunsWords project={project} collection={collection} version={version} onShow={showAbout}/>

    <div className={styles.columns}>
      <div className={styles.main}>
        <h2 className="qa-sr-only">What's in it</h2>
        <Composition
          project={project} collection={collection} is_latest={is_latest} whole={whole.data} summary={summary.data} without_folder={without_folder.data} filters={filters} set={filter}
          error={summary.error ?? whole.error} refetch={() => { summary.refetch(); whole.refetch(); }} busy={summary.isPlaceholderData}
        />
        <Toolbar
          search={search} onSearch={onSearch} filters={filters} onClear={filter} onClearAll={() => filter({ ...no_filters, q: query.q ?? '' })}
          said={paged.isPending || paged.error ? '' : is_filtered ? `${paged.count.toLocaleString('en')} of ${(shown_version.size ?? collection.size ?? 0).toLocaleString('en')}` : version_words(collection, shown_version)}
        >
          {!editing && selected.length === 0 && !paged.error && select_all}
        </Toolbar>
        {!editing && <ChangedRegions project={project} data={changed_regions.data} onUpdate={can_write ? updateRegions : undefined}/>}
        {/* deleted files: batches on this version would fail on them (the server checks them: backend/inputs/files.py) */}
        {missing > 0 && <Callout intent={Intent.WARNING} icon="search" role="status" title={`${plural_number(missing, 'input')} of this version ${missing === 1 ? 'has' : 'have'} a missing file`}>
          Batches on it would fail on {missing === 1 ? 'it' : 'them'}: {can_write ? 'remove them in a new version, or bring their files back' : 'bring their files back, or ask its owners for a new version without them'}.
          {!filters.missing && <>{' '}<Word onClick={() => filter({ missing: 'only' })}>Show {missing === 1 ? 'it' : 'them'}</Word></>}
        </Callout>}
        {paged.error ? <ViewError error={paged.error} refetch={paged.refetch} what="its inputs"/>
          : !paged.isPending && paged.count === 0
            ? <NonIdealState
                icon={is_filtered ? 'search' : 'folder-close'}
                title={is_filtered ? 'No inputs match' : 'This version has no inputs'}
                action={is_filtered ? <Button text="Show all its inputs" onClick={() => { onSearch(''); filter(no_filters); }}/>
                  : can_write ? <Link to={adding}><Button icon="add" text="Add inputs"/></Link> : undefined}
              />
            : <InputGrid
                project={project}
                grid_ref={grid}
                label={`Inputs of ${name}@${version}`}
                count={paged.isPending ? 12 : paged.count}
                item_at={paged.item_at}
                loadMore={paged.loadMore}
                selection={selection}
                onSelectionChange={setSelection}
                onSelectAll={selectAll}
                picking={!!editing}
                onOpen={viewer.openAt}
                viewed={viewer.viewed}
                onHover={preload}
                removed={removed}
                badge={member_badges(changed_regions.badge)}
                picture={MemberPicture}
                busy={paged.isPlaceholderData}
              />}

        <PageNotices error={paged.next_error} what="inputs" retry={paged.retryNext} busy={paged.isFetching} raised={!!editing || selected.length > 0} viewing={viewing}/>
        {!editing && selected.length > 0 && <SelectionBar said={`${members_words(selected)} selected`} onClear={deselect} more={select_all}>
          {user.is_logged && <Button icon="draw" text="Annotate" onClick={() => viewer.openAmong(selected)} title="Opens the first of them, then the next"/>}
          <CopyPathButtons paths={[...new Set(selected.map(full_path))]} text={selected.length === 1 ? 'Copy path' : 'Copy paths'}/>
          <CollectionMenu onOpen={setDialog} allowed={can_create !== false}/>
          {can_write && <Button icon="remove" text="Remove…" onClick={() => { edits.removeSelected(); focus_next(edit_bar); }} title="In a new version, that you save next"/>}
        </SelectionBar>}
        {editing && <EditBar edits={edits} selected={selected} latest={latest} bar_ref={edit_bar} onClear={deselect} onCancel={cancelEditing} more={select_all}/>}
      </div>

      <aside className={styles.aside} aria-label="About this collection" ref={about} tabIndex={-1}>
        <RunsOnIt project={project} collection={collection} version={version} onRun={showHowToRun}/>
        <Versions
          project={project} collection={collection} versions={versions} version={version} can_write={can_write}
          onCompare={(from, to) => set({ compare: `${from}..${to}` })} onShown={() => set({ version: '', ...no_input })}
        />
      </aside>
    </div>

    {tab && <RunOnIt
      project={project} collection={collection} version={version} types={shown_version.regions ? summary.data?.region_types : []} whole={shown_version.size > (shown_version.regions ?? 0)}
      tab={tab} onTab={next => set({ tab: next }, { replace: true })} onClose={() => set({ tab: '' }, { replace: true })}
    />}
    {comparing && <CompareDialog
      can_write={can_write} onShown={() => set({ version: '', compare: '', ...no_input })} project={project} collection={collection} versions={versions} compared={comparing}
      onChange={([from, to]) => set({ compare: `${from}..${to}` }, { replace: true })} onClose={() => set({ compare: '' }, { replace: true })}
    />}
    {renaming && <RenameDialog project={project} collection={collection} focus={renaming} onClose={() => setRenaming(false)}/>}
    {dialog === 'save' && <SaveCollectionDialog project={project} ids={selected.map(member_of)} inputs={selected} notes={provenance} isOpen onClose={() => setDialog(null)} onSaved={deselect}/>}
    {dialog === 'add' && <AddToCollectionDialog project={project} ids={selected.map(member_of)} inputs={selected} notes={provenance} isOpen onClose={() => setDialog(null)} onSaved={deselect}/>}
    <ConflictAlert edits={edits} latest={latest}/>
    <LeaveAlert guard={edits.guard} collection={collection} draft={editing}/>
    <ListViewer project={project} query={query} viewer={viewer} loading={paged.isPending} set={filters.annotation_set} context={`${name}@${version}${viewer.input?.region ? ` · ${region_name(viewer.input.region)}` : ''}`}/>
  </Page>;
};

export default CollectionPage;
