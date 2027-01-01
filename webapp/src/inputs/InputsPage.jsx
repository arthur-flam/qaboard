// /<project>/inputs: every input the project's runs (and its subprojects') used, to find some and save them as a
// collection. The URL says what's shown, so links can be shared:
//   ?q=<search>&folder=<folder of the full paths>&meta=<{key: [values]}, JSON>&database=<database>&live=0 (also inputs
//   whose runs were all deleted)&recorded=<days>&modified=<days> (2025-03-01..2025-03-31, dates.js)&missing=show|only (inputs whose file the server found missing: hidden by default)
//   &unreachable=show|only (inputs in folders the server doesn't see, "not on the server": hidden by default, but those
//   in the viewer's home folder)
//   &sort=path&input=<path> (the viewer: address.js)
//   &ask=<text> or &similar=<input id>: smart search, the inputs that match ranked by what they show (servers with an
//   embeddings service: `smart_search` in /api/v1/config, backend/embeddings.py; and on for the project: `smart_search` in
//   the inputs' answer, Admin → Settings → Smart search)
//   &kind=text,audio: kinds of files, from their names (file_kinds)
//   &annotation_set=<id>&label=<label>&has_annotations=1|without_annotations=1: by their annotations, in sets (docs/rfcs/input-annotations.md)
//   &add_to=<collection id>: users came from a collection to add inputs to it
// Users see full paths (database/path joined): the folders start at the deepest one every input is in.
// The parts are in inputsPage/.
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnchorButton, Button, Classes, Icon, InputGroup, Intent, PopoverNext, Tooltip } from "@blueprintjs/core";

import { Link, history } from "../routing/router";
import { useSelected, updateSelected } from "../routing/selection";
import { useUrlText } from "../hooks/useUrlText";
import { useSiteConfig, useSharedPaths } from "../hooks/server";
import { usePageTitle, join_title, project_name } from "../routing/pageTitle";
import { ViewError } from "../components/states";
import { ref, parse_ref } from '../publicIds';
import { plural_number } from "../utils/plural";
import {
  inputsQuery, inputs_filters_from_query, inputs_defaults_of, no_inputs_filters, folder_from, foldersQuery, collections_index_path,
  facetsQuery, input_name, pretty_name, collectionQuery, full_path, is_smart,
} from "./api";
import { annotationGroupsQuery } from "./annotations";
import { annotations_path } from "./annotationsPage/browse";
import { no_input } from "./address";
import { AddingTo } from "./collections/Unsaved";
import { SaveCollectionDialog, AddToCollectionDialog } from "./CollectionDialogs";
import { CollectionsPanel } from "./CollectionsPanel";
import { useCheckFiles, CheckFilesStatus } from "./CheckFiles";
import { CopyPathButtons } from "./CopyPaths";
import { Dates } from "./Dates";
import { NotCounted } from "./facets";
import { FiltersButton } from "./FiltersButton";
import { useCollections } from "./hooks";
import { collections_icon, inputs_icon } from "./icons";
import { InputGrid, default_input_meta, folder_end, missing_badge } from "./InputGrid";
import { AnnotationFacets } from "./inputsPage/AnnotationFacets";
import { Folders } from "./inputsPage/Folders";
import { HowItWorks } from "./inputsPage/Guide";
import { NoInputsYet, NoMatch } from "./inputsPage/NoInputs";
import { CheckFilesButton, LiveSwitch, PathsInstead, Search } from "./inputsPage/Search";
import { Shown, select_too_many } from "./inputsPage/Shown";
import { useInputsSelection } from "./inputsPage/useInputsSelection";
import { Metadata } from "./Metadata";
import { NoSuchInput } from "./opened";
import { Badges, Lede, Page, SkipTo, WriteButton, annotations_badge, has_badges, who_can_write } from "./page";
import { PageNotices } from "./PageNotices";
import { usePicked } from "./picked";
import { PickedRegions } from "./PickedRegions";
import { usePreloadedViewer } from "./preload";
import { SelectAll } from "./SelectAll";
import { CollectionMenu, SelectionBar } from "./SelectionBar";
import { ListViewer, useListViewer } from "./useListViewer";
import { usePagedInputs } from "./usePaged";
import { focus_grid } from "./useTileGrid";
import { pick_in_selection } from "./gridSelection";
import styles from "./inputsPage/page.module.css";

// The badges of the tiles: its annotations (in the sets shown, or the set filtered by), its file missing
const input_badges = input => {
  const badges = [annotations_badge(input), missing_badge(input)];
  return has_badges(badges) ? <Badges of={badges}/> : null;
};

// The regions ticked in the viewer, once it's closed. Apart from the page: they change with each region people draw in it
const TickedRegions = ({ project }) => <PickedRegions project={project} ticks={usePicked(project)} in_bar/>;

// "Open a collection"
const CollectionsButton = ({ project, docs_root, count }) => {
  const [is_open, setOpen] = useState(false);
  return <PopoverNext
    isOpen={is_open} onInteraction={setOpen} placement="bottom-end"
    content={<CollectionsPanel project={project} docs_root={docs_root} on_inputs_page onPick={() => setOpen(false)}/>}
  >
    <Button
      icon={collections_icon} endIcon="caret-down" aria-haspopup="menu" aria-expanded={is_open}
      text={count ? `Open a collection (${count})` : 'Collections'}
      title={count ? 'The collections of the project: named, versioned sets of inputs' : 'No collections yet: select inputs, then save them as one'}
    />
  </PopoverNext>;
};

// The name of the set filtered by: in the facets, but when no input matches, or when it's archived
const useSetName = (project, filters, facets) => {
  const named = sets => sets?.find(s => String(s.id) === filters.annotation_set || s.public_id === filters.annotation_set)?.name;
  const in_facets = named(facets.data?.annotation_sets);
  const { data, isPending } = useQuery({ ...annotationGroupsQuery(project, { archived: true }), enabled: !!project && !!filters.annotation_set && !facets.isPending && !in_facets });
  const name = in_facets ?? named(data?.groups);
  return { name, shown: name ?? (isPending ? 'a set' : "a set you don't see") };
};

const InputsPage = () => {
  const { project, query } = useSelected();
  const { docs_root, smart_search: smart_on_server } = useSiteConfig();
  // where people don't open the server's folders, it reaches none of their inputs: no "not on the server" filter, and
  // no "Check files", which looks for them on the server's disk
  const shared_paths = useSharedPaths();
  const filters = inputs_filters_from_query(query, { shared_paths });
  const defaults = { ...inputs_defaults_of({ shared_paths }), live: '1', ...no_inputs_filters, ...no_input };
  const setFilters = (changes, { replace = false } = {}) => updateSelected(changes, { replace, defaults });
  const [search, onSearch] = useUrlText(filters.q, q => setFilters({ q }, { replace: true }), 300);

  // -- Three requests, each shown when it's there: the inputs by pages (0.1 s), how many match and where (their count and
  // folders: reads every match), and their metadata (the slowest: reads every match's JSON)
  const counts = useQuery(foldersQuery(project, filters, filters.folder));
  const facets = useQuery(facetsQuery(project, filters));
  // ...of these filters (not the previous ones', shown while the next load)
  const counted = counts.data && !counts.isPlaceholderData ? counts.data : null;
  const paged = usePagedInputs(inputsQuery(project, filters), { total: counted?.total ?? null });
  const { count, loaded, isPending, error, isPlaceholderData } = paged;
  const metadata = facets.data?.metadata ?? [];
  const set = useSetName(project, filters, facets);

  // -- Smart search: where the server and the project have it (admins choose them: `smart_search` in the counts' answer), the main box asks for what the images
  // show, and the paths are searched in the box above the folders. A text asked replaces "like this input". A link that asks for it shows it too (the server
  // then says why it can't)
  const smart_search = !!smart_on_server && counts.data?.smart_search !== false;
  const asks = smart_search || !!filters.ask;
  const [asked, onAsk] = useUrlText(filters.ask, ask => setFilters({ ask, similar: ask ? '' : filters.similar }, { replace: true }), 500);
  const typed = asks ? asked : search;
  const is_searched = !isPending && !isPlaceholderData && typed.trim() === (asks ? filters.ask : filters.q).trim();

  // -- What's filtered
  const filtered = Object.keys(no_inputs_filters).some(name => name === 'meta' ? Object.keys(filters.meta).length > 0 : filters[name]) || filters.missing === 'only' || filters.unreachable === 'only';
  const clearFilters = () => setFilters({
    ...no_inputs_filters,
    missing: filters.missing === 'only' ? 'hide' : filters.missing,
    unreachable: filters.unreachable === 'only' ? 'hide' : filters.unreachable,
  });
  const onClear = filtered ? clearFilters : undefined;
  // those of the column at the left
  const side_filters = [asks && filters.q, filters.folder, filters.recorded, filters.modified, filters.annotation_set, filters.label, filters.has_annotations, filters.without_annotations].filter(Boolean).length + Object.keys(filters.meta).length;
  const [filters_open, setFiltersOpen] = useState(false);
  const hidden_count = (filters.missing === 'hide' ? counted?.missing ?? 0 : 0) + (filters.unreachable === 'hide' ? counted?.offline ?? 0 : 0);
  const check = useCheckFiles(project, filters);

  // -- Selecting
  const selected = useInputsSelection({ project, filters, set_name: set.name, paged, is_counted: !!counted && !isPending && !isPlaceholderData });
  const { selection } = selected;
  const [dialog, setDialog] = useState(null);
  const grid = useRef(null);
  const deselect = () => { selected.clear(); focus_grid(grid); };
  const collections = useCollections(project);
  // the collection's public id, or integer id
  const add_to = query.add_to !== undefined ? parse_ref(String(query.add_to)) : null;
  const { data: added_to } = useQuery({ ...collectionQuery(add_to, null, project), enabled: add_to !== null });

  // -- The viewer: ?input=<path>
  const viewer = useListViewer({ project, query, paged, write: setFilters, defaults });
  const queryClient = useQueryClient();
  const viewing = viewer.is_open;
  // annotated in the viewer: new sets and labels are in the filters once it's closed
  useEffect(() => {
    if (!viewing) queryClient.refetchQueries({ queryKey: ['inputs', project], type: 'active', predicate: query => query.state.isInvalidated });
  }, [viewing, project, queryClient]);
  usePageTitle(join_title(viewer.input && input_name(viewer.input), 'Inputs', project_name(project)));
  const preload = usePreloadedViewer(project, count > 0);
  const annotateSelected = () => {
    // (every match: it's the list, those not loaded too)
    if (selected.is_all) return viewer.openAt(0);
    // as they are in the list, then those selected with other filters
    const listed = loaded.filter(input => selection.selected.has(input.id));
    viewer.openAmong([...listed, ...selected.inputs.filter(input => !listed.some(other => other.id === input.id))]);
  };
  const { item_at, is_selection } = viewer.list;

  // on the tiles: where the input is, from the folder shown: the server's, deeper than the filter when it skipped single folders
  const location = counted?.location ?? filters.folder;
  const tile_meta = input => [folder_end(folder_from(full_path(input), location)).replace(/^\.\/?$/, ''), default_input_meta(input, { folder: false })].filter(Boolean).join(' · ');
  // people came from a run (runInput.js): where to go back once they annotated its input. The address is written anew as inputs open: not from it
  const [from_run] = useState(() => history.location.state?.from_run);
  const [guide_hidden, setGuideHidden] = useState(false);
  const show_guide = !guide_hidden && !collections.isPending && collections.list.length === 0 && count > 0;
  const nothing = !isPending && count === 0;

  return <Page>
    {!!from_run && <Link data-after-viewer="" to={from_run} style={{ alignSelf: 'flex-start' }}><Icon icon="arrow-left"/> Back to the run</Link>}
    <div className={styles.head}>
      <div>
        <h1 className={Classes.HEADING}><Icon icon={inputs_icon} size={20}/>Inputs</h1>
        <Lede>
          The files <strong>{project}</strong> works on: photos, sounds, texts… Open one to mark something in it, or save some as a <Link to={collections_index_path(project)}>collection</Link> to run on.{' '}
          <Link to={annotations_path(project)}>See what's annotated</Link>.
        </Lede>
      </div>
      <CollectionsButton project={project} docs_root={docs_root} count={collections.list.length}/>
    </div>

    {add_to !== null && <AddingTo project={project} collection={added_to}/>}
    {viewer.missing && <NoSuchInput query={query} onClose={viewer.close}/>}
    {show_guide && <HowItWorks onDismiss={() => setGuideHidden(true)}/>}
    {count > 0 && <SkipTo what="inputs" onSkip={() => focus_grid(grid)}/>}

    <div className={styles.layout}>
      <FiltersButton className={styles.filters_toggle} count={side_filters} is_open={filters_open} onToggle={setFiltersOpen}/>
      <aside className={styles.aside} aria-label="Filters" data-open={filters_open || undefined}>
        {asks && <InputGroup
          type="search" leftIcon="search" size="small" placeholder="Search paths, e.g. night street" aria-label="Search paths" value={search} onChange={onSearch} className={styles.search}
          rightElement={search ? <Button variant="minimal" size="small" icon="cross" aria-label="Clear the path search" onClick={() => onSearch('')}/> : undefined}
        />}
        <Folders project={project} filters={filters} setFilters={setFilters}/>
        {/* (the list's Retry asks for them too) */}
        {!error && facets.error && !facets.data && <NotCounted what="their dates, metadata and annotations" refetch={facets.refetch} busy={facets.isFetching}/>}
        <Dates dates={facets.data?.dates} filters={filters} setFilters={setFilters} explain={!filtered}/>
        <Metadata metadata={metadata} project={project} filters={filters} setFilters={setFilters} loading={!facets.data} explain={!filtered && count > 0} docs_root={docs_root}/>
        <AnnotationFacets project={project} filters={filters} setFilters={setFilters} sets={facets.data?.annotation_sets ?? []} labels={facets.data?.labels ?? []} set_name={set.shown}/>
      </aside>

      <div className={styles.main}>
        <Search asks={asks} typed={typed} onType={asks ? onAsk : onSearch} is_searched={is_searched} toResults={() => focus_grid(grid, { first: true })}>
          <LiveSwitch live={filters.live} setFilters={setFilters}/>
          {shared_paths && <CheckFilesButton check={check} disabled={!count && !hidden_count}/>}
        </Search>
        {asks && <PathsInstead typed={asked} onSearch={() => { setFilters({ ask: '', q: asked.trim() }); onAsk(''); }}/>}
        <CheckFilesStatus check={check} onShowMissing={() => setFilters({ missing: 'only' })}/>
        <Shown
          project={project} filters={filters} setFilters={setFilters} counted={counted} count={counted || (counts.isError && !isPending) ? count : undefined} failed={!!error} asks={asks} set_name={set.shown}
          shared_paths={shared_paths} selected={selected} onClear={onClear} sort_keys={metadata.filter(f => f.distinct > 1).map(f => f.key).sort((a, b) => a.localeCompare(b))}
        />

        {error ? <ViewError error={error} refetch={() => { paged.refetch(); counts.refetch(); facets.refetch(); }} what="the inputs"/>
          : nothing && (filtered || !filters.live || hidden_count > 0) ? <NoMatch project={project} filters={filters} setFilters={setFilters} counted={counted} smart={is_smart(filters) && counted?.smart} onClear={onClear}/>
          : nothing ? <NoInputsYet project={project} live={filters.live} setFilters={setFilters}/>
          : <InputGrid
              project={project}
              grid_ref={grid}
              // other filters: the inputs shown stay, dimmed, until the next ones are there
              busy={isPlaceholderData}
              label={`Inputs of ${project}`}
              count={isPending ? 24 : count}
              item_at={paged.item_at}
              loadMore={paged.loadMore}
              {...selected.grid}
              onOpen={viewer.openAt}
              viewed={viewer.viewed}
              onHover={preload}
              meta={tile_meta}
              badge={input_badges}
              onCheckFiles={check.running || !shared_paths ? undefined : check.start}
            />}

        <PageNotices error={paged.next_error} what="inputs" retry={paged.retryNext} busy={paged.isFetching} raised={selected.count > 0} viewing={viewing}/>
        {selected.count > 0 && <SelectionBar
          said={`${plural_number(selected.count, 'input')} selected${selected.more_words}`} onClear={deselect}
          more={!selected.is_all && selected.count < count && !!counted && <SelectAll count={count} onSelect={selected.selectAll} loading={selected.selecting > 0} too_many={selected.too_many && select_too_many}/>}
        >
          {selected.is_all || selected.not_loaded === 0
            ? <Button icon="draw" text="Annotate" title="Opens them one after the other, to mark what's in each" onClick={annotateSelected}/>
            : <Tooltip content={`Only ${selected.inputs.length.toLocaleString('en')} of them are loaded here: save them as a collection to annotate them all, or filter the inputs and select every match.`} placement="top">
                <AnchorButton icon="draw" text="Annotate" disabled/>
              </Tooltip>}
          {selected.not_loaded === 0
            ? <CopyPathButtons paths={selected.inputs.map(full_path)} text={selected.count === 1 ? 'Copy path' : 'Copy paths'}/>
            : <Tooltip content="Only the paths of the inputs loaded are known here: save them as a collection, then copy its paths with qa collections show." placement="top">
                <AnchorButton icon="duplicate" text="Copy paths" disabled/>
              </Tooltip>}
          <CollectionMenu onOpen={setDialog} allowed={collections.can_create !== false} primary={!added_to}/>
          {add_to !== null && added_to && <WriteButton allowed={added_to.can_edit !== false} who={who_can_write(added_to.project ?? project)} intent={Intent.PRIMARY} icon="add" text={`Add to ${pretty_name(added_to.name)}`} onClick={() => setDialog('add-to')}/>}
        </SelectionBar>}
        {/* ticked in the viewer: they stay when it's closed */}
        {!viewing && <TickedRegions project={project}/>}
      </div>
    </div>

    {dialog === 'save' && <SaveCollectionDialog project={project} ids={selected.ids} inputs={selected.inputs} notes={selected.provenance} filters={selected.filters} isOpen onClose={() => setDialog(null)} onSaved={deselect}/>}
    {(dialog === 'add' || dialog === 'add-to') && <AddToCollectionDialog project={project} ids={selected.ids} inputs={selected.inputs} notes={selected.provenance} filters={selected.filters} isOpen initial={dialog === 'add-to' ? (added_to?.id ?? add_to) : null} onClose={() => setDialog(null)}/>}

    <ListViewer
      project={project} query={query} viewer={viewer} loading={isPending} set={filters.annotation_set} context={filters.folder || undefined}
      onFindSimilar={smart_search ? input => setFilters({ similar: String(ref(input)), ask: '', ...no_input }) : undefined}
      // from the page's list, or the selection: not one opened alone
      {...(viewer.index >= 0 ? {
        selected: selection.selected.has(viewer.input.id),
        onToggleSelected: index => { const next = pick_in_selection(selection, index, item_at); selected.change(is_selection ? { ...next, anchor: null } : next); },
      } : {})}
    />
  </Page>;
};

export default InputsPage;
