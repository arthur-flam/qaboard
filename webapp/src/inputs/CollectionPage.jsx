// /<project>/collections/<id>: what a collection has, its inputs, who runs on it, its versions, and how to run on it. The parts are in collections/.
//   ?version=<n>: an older version (the latest by default), ?q=&folder=&kind=...: which of its inputs (collections/filters.js),
//   ?tab=yaml|python|shell: "Run on it", ?compare=2..4: two versions, ?input=<path>&region=<x,y,w,h, or 12.4-15s>: the viewer (address.js)
// Editing removes inputs, or adds some from the Inputs page (?add_to=<id>), then saves the next version: older
// versions never change. What isn't saved is a draft (collections/draft.js), that goes with people to the Inputs page; anywhere else, they're asked
// first. When someone saved meanwhile, the server answers 409: users reload, or save theirs on top.
import { Fragment, useEffect, useEffectEvent, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Classes, Colors, Icon, InputGroup, Intent, Menu, MenuDivider, MenuItem, PopoverNext, Tag } from "@blueprintjs/core";

import { http, errorMessage } from "../api/http";
import { Link, history, useRouter } from "../routing/router";
import { useSelected, updateSelected, stringify_query } from "../routing/selection";
import { useLeaveGuard } from "../routing/useLeaveGuard";
import { useUrlText } from "../hooks/useUrlText";
import { useUser } from "../hooks/server";
import { copyWithToast, copyLink } from "../utils/clipboard";
import { usePageTitle, join_title, project_name } from "../routing/pageTitle";
import { toaster } from "../toaster";
import {
  collectionQuery, collectionInputsQuery, collectionSummaryQuery, collection_ref, collection_path, inputs_path, pretty_name, export_yaml_url, fetchMembers,
  member_of, members_words, next_members, is_conflict, pin_label, pin_key, is_pinned_for, creator_name, name_parts, conflict_data, input_name,
  collections_index_path, collection_keys, full_path,
} from "./api";
import { useCollections, useCollectionActions } from "./hooks";
import { collections_icon } from "./icons";
import { NextPageError } from "./NextPageError";
import { usePagedInputs } from "./usePaged";
import { InputGrid, missing_badge, crop_badge, region_name } from "./InputGrid";
import { empty_selection, item_key } from "./gridSelection";
import { InputViewer } from "./InputViewer";
import { usePreloadedViewer } from "./preload";
import { input_address, no_input } from "./address";
import { close_viewer, open_viewer } from "./viewerHistory";
import { useOpenedInput, SamePathDialog, NoSuchInput } from "./opened";
import { ChangedRegions, said_not_updated, said_updated, useChangedRegions } from "./CollectionChanges";
import { Page, WriteButton, annotations_badge, who_can_create } from "./InputsPage";
import { CopyPathButtons } from "./CopyPaths";
import { AddToCollectionDialog, SaveCollectionDialog } from "./CollectionDialogs";
import { CannotShow, ViewError, NonIdealState } from "../components/states";
import { ref, parse_ref } from '../publicIds';
import { Callout } from "../components/headings";
import { plural_number } from "../utils/plural";
import { full_date, relative } from "./dates";
import { CompareDialog, parse_compare } from "./collections/Compare";
import { Composition } from "./collections/Composition";
import { MemberPicture } from "./collections/MemberPicture";
import { RenameDialog } from "./collections/RenameDialog";
import { RunOnIt, run_tabs } from "./collections/RunOnIt";
import { RunsOnIt } from "./collections/RunsOnIt";
import { Versions } from "./collections/Versions";
import { LeaveAlert } from "./collections/Unsaved";
import { draftOf, new_draft, setDraft, useDraft } from "./collections/draft";
import { active_filters, filters_from_query, filters_params, filters_words, no_filters } from "./collections/filters";
import styles from "./collections/page.module.css";

// A member's badges: a region of its input (a crop), its annotations (not on a region: they're counted on the whole input), its file missing
const member_badges = changed_badge => input => {
  const badges = [crop_badge(input), changed_badge(input), !input.region && annotations_badge(input), missing_badge(input)].filter(Boolean);
  return badges.length ? <>{badges.map((badge, i) => <span key={i} style={{ marginLeft: i ? 4 : 0 }}>{badge}</span>)}</> : null;
};
const url_defaults = { ...no_filters, ...no_input, tab: '', version: '', compare: '' };

// Pin for the user's groups, or everyone on the project (owners)
const PinMenu = ({ collection, my_groups, can_pin_everyone, togglePin }) => {
  const pinned = collection.pinned_for ?? [];
  // groups pinned for, that the server didn't list as the user's
  const others = pinned.filter(g => pin_key(g) !== 'everyone' && !my_groups.some(m => pin_key(m) === pin_key(g)));
  const check = group => is_pinned_for(collection, group) ? 'tick' : 'blank';
  return <Menu aria-label="Pin">
    <MenuItem
      icon={check(null)}
      text="Everyone on the project"
      label={can_pin_everyone === false ? 'owners' : undefined}
      disabled={can_pin_everyone === false}
      title="Pinned collections are listed first in the sidebar"
      onClick={() => togglePin(collection, null).catch(() => {})}
    />
    {my_groups.length > 0 && <MenuDivider title="My groups"/>}
    {my_groups.map(group => <MenuItem key={pin_key(group)} icon={check(group)} text={pin_label(group)} onClick={() => togglePin(collection, group).catch(() => {})}/>)}
    {others.length > 0 && <MenuDivider title="Also pinned for"/>}
    {others.map(group => <MenuItem key={pin_key(group)} icon="tick" text={pin_label(group)} onClick={() => togglePin(collection, group).catch(() => {})}/>)}
  </Menu>;
};

// Why we can't show a collection
// the page's title: nothing else shows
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
  // the inputs selected, when the viewer goes through them only
  const [among, setAmong] = useState(null);
  const opened = useOpenedInput({ project, query, items: among ?? paged.items, write: set });
  const viewed_index = opened.index;
  const viewer_open = opened.is_open;
  // closed, also with Back
  useEffect(() => {
    if (!viewer_open) return undefined;
    return () => {
      setAmong(null);
      // what was annotated meanwhile: the list stayed as it was under the viewer (useAnnotations.js)
      for (const kind of ['collection-inputs', 'collection-summary']) queryClient.refetchQueries({ queryKey: [kind, String(id)], type: 'active', stale: true });
    };
  }, [viewer_open, id, queryClient]);
  const preload = usePreloadedViewer(project, paged.count > 0);
  usePageTitle(join_title(opened.input && input_name(opened.input), collection ? pretty_name(collection.name) : 'Collection', project_name(project)));

  const draft = useDraft(collection);
  // with nothing removed yet, people can go to another version: they edit the one they see
  const editing = draft && draft.removed.size === 0 ? { ...draft, from: version === collection.latest_version ? null : version } : draft;
  const [selection, setSelection] = useState(empty_selection);
  const [dialog, setDialog] = useState(null);
  // another version: other inputs
  const [selected_in, setSelectedIn] = useState(version);
  if (version !== selected_in) {
    setSelectedIn(version);
    setSelection(empty_selection);
    setAmong(null);
  }
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(null);
  const [renaming, setRenaming] = useState(false);
  const [finding, setFinding] = useState(false);
  // regions as they were saved, while their annotations go on: only the latest version is updated
  const changed_regions = useChangedRegions(collection, project, { enabled: version === collection?.latest_version });

  const adding = collection && inputs_path(project, { add_to: ref(collection) });
  const guard = useLeaveGuard(editing?.removed.size > 0, ({ pathname, search: params }) => `${pathname}${params}` === adding
    || (pathname === window.location.pathname && (new URLSearchParams(params).get('version') ?? '') === String(version_param ?? '')));
  // nothing to keep: editing ends with the page
  const endEditing = useEffectEvent(() => { if (collection && !draftOf(collection)?.removed.size) setDraft(collection, null); });
  useEffect(() => () => endEditing(), []);

  if (id === null) return <Page><Problem status={404} project={project}/></Page>;
  if (error) return <Page><Problem error={error} refetch={refetch} project={project}/></Page>;
  if (isPending || !collection) return <Page aria-busy="true">
    <h1 className={`${Classes.HEADING} ${Classes.SKELETON}`}>Loading the collection</h1>
    <p className={Classes.SKELETON}>Its versions and inputs</p>
    <Composition/>
    <InputGrid project={project} count={12} item_at={() => undefined} label="Loading the inputs" selectable={false}/>
  </Page>;

  const latest = collection.latest_version;
  const is_latest = version === latest;
  const versions = [...(collection.versions ?? [])].sort((a, b) => b.version - a.version);
  const shown_version = collection.version ?? versions.find(v => v.version === version) ?? {};
  const is_other_project = collection.inherited ?? (!!collection.project && collection.project !== project);
  const can_write = user.is_logged && collection.can_edit !== false;
  const removed = editing?.removed ?? new Map();
  const members_of = v => members_words({ size: v?.size ?? collection.size, regions: v?.regions, region_inputs: v?.region_inputs });
  const updateRegions = async () => {
    try {
      said_updated(collection, await actions.save(collection, { base_version: latest, update_regions: true }));
    } catch (error) {
      said_not_updated(collection, error);
      actions.refresh(collection);
    }
  };
  const selected = [...selection.selected.values()];

  const setEditing = draft => setDraft(collection, draft);
  const startEditing = () => setEditing(new_draft(latest, is_latest ? null : version));
  const removeSelected = () => {
    setEditing({ ...(editing ?? new_draft(latest, is_latest ? null : version)), removed: new Map([...removed, ...selection.selected]) });
    setSelection(empty_selection);
  };
  const restoreSelected = () => {
    const next = new Map(removed);
    for (const key of selection.selected.keys()) next.delete(key);
    setEditing({ ...editing, removed: next });
    setSelection(empty_selection);
  };
  const save = async base_version => {
    setSaving(true);
    try {
      // what someone saved meanwhile is kept: these changes go on top. But when people edit an older version, theirs is made from that one
      const members = await fetchMembers(collection.id, editing.from ?? base_version, { project });
      const left_out = members.filter(member => removed.has(item_key(member)));
      if (left_out.length === 0) {
        toaster.show({ message: `@${base_version} has none of them anymore: nothing to save.`, intent: Intent.PRIMARY, icon: 'info-sign', timeout: 6000 });
        reload();
        return;
      }
      const inputs = next_members(members.map(member_of), { removed: [...removed.keys()] });
      const saved = await actions.save(collection, { inputs, base_version, notes: editing.notes.trim() || `Removed ${members_words(left_out)}` });
      const new_version = saved?.latest_version ?? base_version + 1;
      toaster.show({ message: `Saved ${pretty_name(collection.name)}@${new_version}, with ${members_words(inputs)}`, intent: Intent.SUCCESS, icon: 'floppy-disk', timeout: 5000 });
      guard.release();
      setEditing(null);
      setConflict(null);
      set({ version: '' });
    } catch (err) {
      if (is_conflict(err)) {
        const fresh = await queryClient.fetchQuery({ ...collectionQuery(ref(collection), null, project), staleTime: 0 }).catch(() => null);
        setConflict({ latest: conflict_data(err).latest_version ?? fresh?.latest_version ?? null, by: creator_name(fresh?.version ?? fresh) });
      }
    } finally {
      setSaving(false);
    }
  };
  function reload() {
    guard.release();
    setConflict(null);
    setEditing(null);
    for (const key of collection_keys(collection)) {
      queryClient.invalidateQueries({ queryKey: ['collection', key] });
      queryClient.invalidateQueries({ queryKey: ['collection-inputs', key] });
    }
    set({ version: '' });
  }

  const viewed_at = among ? index => among[index] : paged.item_at;
  const openViewer = index => {
    const input = viewed_at(index);
    if (input) open_viewer({ ...input_address(input), annotation: '' }, { is_open: opened.is_open, defaults: url_defaults });
  };
  const viewSelected = () => {
    setAmong(selected);
    open_viewer({ ...input_address(selected[0]), annotation: '' }, { is_open: opened.is_open, defaults: url_defaults });
  };
  const closeViewer = () => close_viewer(no_input, { defaults: url_defaults });
  // the annotation selected in it
  const onLink = annotation => set({ annotation }, { replace: true });
  // the version's inputs without annotations, from the first one: next goes to the next to annotate
  const annotate = async () => {
    setFinding(true);
    try {
      const { inputs } = (await http.get(`/api/v1/collections/${id}/inputs`, { params: { ...params, has_annotations: undefined, label: undefined, without_annotations: 1, version: version_param ?? undefined, project, limit: 1 } })).data;
      if (inputs.length === 0) toaster.show({ message: 'All of them have annotations.', intent: Intent.SUCCESS, icon: 'tick' });
      else set({ without_annotations: '1', has_annotations: '', label: '', ...input_address(inputs[0]), region: '', annotation: '' });
    } catch (failure) {
      toaster.show({ message: `Could not find the next input: ${errorMessage(failure)}`, intent: Intent.DANGER, icon: 'error' });
    } finally {
      setFinding(false);
    }
  };
  const annotations = summary.data?.annotations;
  const not_annotated = annotations ? annotations.of - annotations.annotated : 0;
  const chips = active_filters(filters);
  const is_filtered = Object.keys(params).length > 0;
  const comparing = parse_compare(query.compare, latest);

  const name = pretty_name(collection.name);
  const parts = name_parts(collection.name);
  const filtered_by = filters_words(filters);
  // what's on the screen: the version, the filters. Others can't open a personal one: said at once, with what to do
  const copyIt = () => {
    const ref_text = collection_ref(collection, is_latest ? undefined : version);
    const is_personal = collection.shared === false;
    const several = Object.keys(params).length > 1 || Object.keys(filters.meta).length > 1;
    const copied = `Copied the link to the collection${filtered_by ? `, with its filter${several ? 's' : ''}: ${filtered_by}` : ''}`;
    copyLink({
      url: `${window.location.origin}${collection_path(project, collection)}${stringify_query({ version: is_latest ? undefined : version, ...params }).replace(/^(?=.)/, '?')}`,
      text: filtered_by ? `${ref_text}, ${filtered_by}` : ref_text, details: collection.description?.split('\n')[0],
    }, {
      what: 'the link to the collection',
      ...(is_personal ? {
        message: `${copied}. Only you can open it: it's personal.`, icon: 'person', intent: Intent.WARNING, timeout: 10000,
        action: collection.mine && can_share !== false ? { text: 'Share with the project', onClick: () => actions.setShared(collection, true).catch(() => {}) } : undefined,
      } : filtered_by ? { message: copied } : {}),
    });
  };
  // the notes of what's made from the selection
  const provenance = `From ${collection_ref(collection, version)}${filtered_by ? `: ${filtered_by}` : ''}`;
  const said_version = shown_version.created_at ?? collection.created_at;
  return <Page aria-labelledby="collection-title">
    <nav aria-label="Breadcrumb" className={`${styles.breadcrumb} ${Classes.TEXT_MUTED}`}>
      {/* collections have their own page, apart from the inputs */}
      <Link to={collections_index_path(project)}><Icon icon={collections_icon} size={12}/> Collections</Link>
      {parts.length > 1 && <><span aria-hidden>›</span><Link to={`${collections_index_path(project)}?q=${encodeURIComponent(`${parts[0]}/`)}`} title={`The collections in ${parts[0]}`}>{parts[0]}</Link></>}
      <span aria-hidden>›</span>
      <span aria-current="page">{parts.slice(parts.length > 1 ? 1 : 0).join(' / ')}</span>
    </nav>

    <header className={styles.header}>
      <div className={styles.about}>
        <div className={styles.title}>
          <h1 id="collection-title" className={Classes.HEADING}>
            {/* the project only when it's another's: the sidebar and breadcrumb say which project this is */}
            {is_other_project && <span className={`${styles.owner} ${Classes.TEXT_MUTED}`}>{collection.project}:</span>}
            {parts.map((part, i) => <Fragment key={i}>{i > 0 && <span className={styles.separator}> / <wbr/></span>}{part}</Fragment>)}
          </h1>
          <PopoverNext placement="bottom-start" content={<Menu aria-label="Versions">
            {versions.map(v => <MenuItem
              key={v.version}
              icon={v.version === version ? 'tick' : 'blank'}
              text={<>@{v.version}{v.version === latest && <span className={Classes.TEXT_MUTED}> · latest</span>}</>}
              label={`${members_of(v)} · ${relative(v.created_at)}`}
              title={[v.notes, creator_name(v) && `by ${creator_name(v)}`].filter(Boolean).join('\n')}
              onClick={() => set({ version: v.version === latest ? '' : String(v.version), ...no_input })}
            />)}
          </Menu>}>
            <Button size="small" endIcon="caret-down" text={<>@{version}{is_latest ? ' · latest' : ''}</>} aria-label={`Version ${version}${is_latest ? ', the latest' : ''}: pick another`}/>
          </PopoverNext>
          {collection.archived && <Tag intent={Intent.WARNING} icon="archive">archived</Tag>}
          {collection.shared === false && <Tag minimal icon="person" title="Only you see it, in your lists and your batches">personal</Tag>}
          {(collection.pinned_for ?? []).map(g => <Tag key={pin_key(g)} minimal icon="pin" title="Listed first">{pin_label(g)}</Tag>)}
        </div>
        {!!collection.description && <p className={styles.description}>{collection.description}</p>}
        <p className={`${styles.meta} ${Classes.TEXT_MUTED}`}>
          <strong>{members_of(shown_version)}</strong> · <span title={full_date(said_version)}>
            {versions.length > 1 ? 'saved' : 'created'} by {creator_name(shown_version) ?? creator_name(collection) ?? 'someone'} {relative(said_version)}
          </span>
          {is_other_project && <> · from the parent project <strong>{collection.project}</strong></>}
          {!collection.description && can_write && <> · <button type="button" className={styles.word} onClick={() => setRenaming('description')}>Say what it's for</button></>}
        </p>
      </div>
      <div className={styles.actions}>
        <Button intent={Intent.PRIMARY} icon="play" text="Run on it" onClick={() => set({ tab: 'yaml' }, { replace: true })} title="In a batch, from Python or the shell"/>
        {user.is_logged && not_annotated > 0 && <Button icon="draw" text="Annotate" disabled={!!editing} loading={finding} onClick={annotate} title={`Opens the first of the ${plural_number(not_annotated, 'input')} without annotations`}/>}
        {/* they stay in place: a second click would open what slides under the pointer */}
        {can_write && <Button icon="edit" text="Edit" disabled={!!editing} onClick={startEditing} title="Remove or add inputs, then save a new version"/>}
        {can_write && collection.shared !== false && <PopoverNext placement="bottom-end" content={<PinMenu collection={collection} my_groups={my_groups} can_pin_everyone={collection.can_pin_everyone} togglePin={actions.togglePin}/>}>
          <Button icon="pin" aria-label="Pin" title="Pin it for a group, or everyone: it's listed first in their sidebar"/>
        </PopoverNext>}
        {user.is_logged && <Button
          icon={<Icon icon="heart" color={collection.favorite ? Colors.RED4 : undefined}/>}
          aria-label={collection.favorite ? 'Favorite' : 'Add to favorites'}
          title={collection.favorite ? 'Remove from your favorites' : 'Add to your favorites'}
          aria-pressed={!!collection.favorite}
          onClick={() => actions.toggleFavorite(collection).catch(() => {})}
        />}
        <PopoverNext placement="bottom-end" content={<Menu>
          <MenuItem icon="link" text="Copy the link" label={filtered_by ? 'with its filters' : undefined} onClick={copyIt}/>
          <MenuItem icon="duplicate" text="Copy its name" label={<code>{collection_ref(collection, version)}</code>} onClick={() => copyWithToast(collection_ref(collection, version), { what: 'the name' })}/>
          <MenuItem icon="download" text="Download a batch file" href={export_yaml_url(collection, version)} download/>
          {can_write && <MenuDivider/>}
          {can_write && <MenuItem icon="edit" text="Rename or describe…" onClick={() => setRenaming('name')}/>}
          {/* who sees it: its creator decides, sharing needs the developer role (the server says so if not) */}
          {collection.mine && can_share !== false && <MenuItem
            icon={collection.shared === false ? 'people' : 'person'}
            text={collection.shared === false ? 'Share with the project' : 'Make personal'}
            title={collection.shared === false ? 'Everyone on the project sees it, in lists and in their batches' : 'Only you will see it: batches of others that use it will fail'}
            onClick={() => actions.setShared(collection, collection.shared === false).catch(() => {})}
          />}
          {can_write && <MenuItem
            icon={collection.archived ? 'unarchive' : 'archive'}
            text={collection.archived ? 'Unarchive' : 'Archive'}
            title={collection.archived ? 'List it again' : 'Hide it from lists: it keeps working in code and batch files'}
            onClick={() => actions.setArchived(collection, !collection.archived).catch(() => {})}
          />}
        </Menu>}>
          <Button icon="more" aria-label="More actions"/>
        </PopoverNext>
      </div>
    </header>

    {opened.missing && <NoSuchInput query={query} onClose={closeViewer}/>}
    {collection.archived && <Callout intent={Intent.WARNING} icon="archive" compact>
      Archived: it's hidden from lists, and still works in code and batch files.{' '}
      {can_write && <Button size="small" variant="minimal" text="Unarchive" onClick={() => actions.setArchived(collection, false).catch(() => {})}/>}
    </Callout>}
    {!is_latest && <Callout intent={Intent.PRIMARY} icon="history" compact>
      You're looking at <strong>@{version}</strong>. The latest version is <Link to={collection_path(project, collection)}>@{latest}</Link>:{' '}
      <button type="button" className={styles.word} onClick={() => set({ compare: `${version}..${latest}` })}>what changed since</button>.
      {editing && <> Saving makes <strong>@{latest + 1}</strong> from @{version}'s inputs.</>}
    </Callout>}

    <div className={styles.columns}>
      <div className={styles.main}>
        <h2 className={styles.hidden}>What's in it</h2>
        <Composition
          project={project} collection={collection} is_latest={is_latest} whole={whole.data} summary={summary.data} without_folder={without_folder.data} filters={filters} set={filter}
          error={summary.error ?? whole.error} refetch={() => { summary.refetch(); whole.refetch(); }} busy={summary.isPlaceholderData}
        />
        <div className={styles.toolbar}>
          <InputGroup type="search" leftIcon="search" placeholder="Search its inputs" aria-label="Search the collection's inputs" value={search} onChange={onSearch} className={styles.search}/>
          <span className={Classes.TEXT_MUTED} aria-live="polite">
            {paged.isPending ? '' : is_filtered ? `${paged.count.toLocaleString('en')} of ${(shown_version.size ?? collection.size ?? 0).toLocaleString('en')}` : members_of(shown_version)}
          </span>
          {chips.map(({ key, text, clear }) => <Tag key={key} minimal intent={Intent.PRIMARY} onRemove={() => filter(clear)}>{text}</Tag>)}
          {chips.length > 1 && <Button size="small" variant="minimal" text="Clear" onClick={() => filter({ ...no_filters, q: query.q ?? '' })}/>}
        </div>
        {!editing && <ChangedRegions project={project} data={changed_regions.data} onUpdate={can_write ? updateRegions : undefined}/>}
        {/* deleted files: batches on this version would fail on them (the server checks them: backend/inputs/files.py) */}
        {paged.first?.missing > 0 && <Callout intent={Intent.WARNING} icon="search" role="status" title={`${plural_number(paged.first.missing, 'input')} of this version ${paged.first.missing === 1 ? 'has' : 'have'} a missing file`}>
          Batches on it would fail on {paged.first.missing === 1 ? 'it' : 'them'}: {can_write ? 'remove them in a new version, or bring their files back' : 'bring their files back, or ask its owners for a new version without them'}.
          {!filters.missing && <>{' '}<button type="button" className={styles.word} onClick={() => filter({ missing: 'only' })}>Show {paged.first.missing === 1 ? 'it' : 'them'}</button></>}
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
                label={`Inputs of ${name}@${version}`}
                count={paged.isPending ? 12 : paged.count}
                item_at={paged.item_at}
                loadMore={paged.loadMore}
                selection={selection}
                onSelectionChange={setSelection}
                onOpen={openViewer}
                viewed={!among && viewed_index >= 0 ? viewed_index : null}
                onHover={preload}
                removed={removed}
                badge={member_badges(changed_regions.badge)}
                picture={MemberPicture}
                busy={paged.isPlaceholderData}
              />}

        <NextPageError error={paged.next_error} what="inputs" retry={() => paged.fetchNextPage()} busy={paged.isFetchingNextPage} raised={editing || selected.length > 0}/>
        {!editing && selected.length > 0 && <div role="region" aria-label="Selection" className={`${styles.edit_bar} ${Classes.DARK}`}>
          <strong>{members_words(selected)} selected</strong>
          <Button variant="minimal" text="Clear" onClick={() => setSelection(empty_selection)}/>
          <span style={{ flex: 1 }}/>
          <CopyPathButtons paths={[...new Set(selected.map(full_path))]} text={selected.length === 1 ? 'Copy path' : 'Copy paths'}/>
          {user.is_logged && <Button icon="draw" text="Annotate" onClick={viewSelected} title="Opens the first of them, then the next"/>}
          {can_write && <Button icon="remove" text="Remove…" onClick={removeSelected} title="In a new version, that you save next"/>}
          <WriteButton allowed={can_create !== false} who={who_can_create} icon="add-to-folder" text="Add to collection…" onClick={() => setDialog('add')}/>
          <WriteButton allowed={can_create !== false} who={who_can_create} intent={Intent.PRIMARY} icon="floppy-disk" text="Save as collection" onClick={() => setDialog('save')}/>
        </div>}
        {editing && <div role="region" aria-label="Editing" className={`${styles.edit_bar} ${Classes.DARK}`}>
          {selected.length === 0 && <strong>Editing</strong>}
          <span className={Classes.TEXT_MUTED} role="status">
            {[selected.length > 0 && `${selected.length.toLocaleString('en')} selected`, removed.size > 0 && `${removed.size.toLocaleString('en')} to remove`].filter(Boolean).join(' · ') || 'Select what to remove'}
          </span>
          {selected.length > 0 && !selected.every(i => removed.has(item_key(i))) && <Button intent={Intent.DANGER} icon="remove" text={`Remove ${selected.length}`} onClick={removeSelected}/>}
          {selected.some(i => removed.has(item_key(i))) && <Button icon="undo" text="Keep them" onClick={restoreSelected}/>}
          <Button icon="add" text="Add inputs" onClick={() => history.push(adding)} title={removed.size > 0 ? 'Pick them on the Inputs page: one new version adds them, and removes these' : 'Pick them on the Inputs page: they are added in a new version'}/>
          <InputGroup
            aria-label="Notes for the new version" placeholder="What changed, and why" value={editing.notes} className={styles.edit_notes}
            onChange={event => setEditing({ ...editing, notes: event.target.value })}
          />
          <Button text="Cancel" onClick={() => { guard.release(); setEditing(null); setSelection(empty_selection); }}/>
          <Button intent={Intent.PRIMARY} icon="floppy-disk" text={`Save version ${latest + 1}`} loading={saving} disabled={removed.size === 0} onClick={() => save(editing.base_version)} title={removed.size === 0 ? "Remove inputs first, or add some" : undefined}/>
        </div>}
      </div>

      <aside className={styles.aside} aria-label="About this collection">
        <RunsOnIt project={project} collection={collection} version={version} onRun={() => set({ tab: 'yaml' }, { replace: true })}/>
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
    <Alert
      isOpen={!!conflict}
      icon="warning-sign"
      intent={Intent.WARNING}
      cancelButtonText="Reload"
      confirmButtonText={`Save anyway, as @${(conflict?.latest ?? latest) + 1}`}
      onCancel={reload}
      onConfirm={() => conflict?.latest && save(conflict.latest)}
      canEscapeKeyCancel={false}
    >
      <p><strong>Someone saved {conflict?.latest ? `@${conflict.latest}` : 'a new version'}{conflict?.by ? ` (${conflict.by})` : ''} while you were editing.</strong></p>
      {editing?.from
        ? <p>Save anyway, and your version is made from @{editing.from}'s inputs: it won't have what changed in {conflict?.latest ? `@${conflict.latest}` : 'theirs'}. Or reload, and start over.</p>
        : <p>Save anyway, and your changes go on top of {conflict?.latest ? `@${conflict.latest}` : 'theirs'}: what changed in it stays. Or reload to see it first, and start over.</p>}
    </Alert>

    {viewed_index >= 0 && <InputViewer
      project={project}
      count={among ? among.length : paged.count}
      item_at={viewed_at}
      loadMore={among ? undefined : paged.loadMore}
      index={viewed_index}
      onIndexChange={openViewer}
      onClose={closeViewer}
      linked={query.annotation}
      onLink={onLink}
      context={`${name}@${version}${opened.input?.region ? ` · ${region_name(opened.input.region)}` : ''}`}
    />}
    {/* on a page of the list not loaded yet, or in another version */}
    {viewed_index < 0 && opened.input && !opened.choices && <InputViewer project={project} count={1} item_at={() => opened.input} index={0} onIndexChange={() => {}} onClose={closeViewer} linked={query.annotation} onLink={onLink}/>}
    {dialog === 'save' && <SaveCollectionDialog project={project} ids={selected.map(member_of)} inputs={selected} notes={provenance} isOpen onClose={() => setDialog(null)} onSaved={() => setSelection(empty_selection)}/>}
    {dialog === 'add' && <AddToCollectionDialog project={project} ids={selected.map(member_of)} inputs={selected} notes={provenance} isOpen onClose={() => setDialog(null)} onSaved={() => setSelection(empty_selection)}/>}
    <LeaveAlert guard={guard} collection={collection} draft={editing}/>
    {opened.choices && <SamePathDialog choices={opened.choices} onPick={input => set({ ...input_address(input, opened.choices.filter(other => other.id !== input.id)), region: query.region ?? '' }, { replace: true })} onClose={closeViewer}/>}
  </Page>;
};

export default CollectionPage;
