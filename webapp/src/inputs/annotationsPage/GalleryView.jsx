// /<project>/annotations: what's annotated on the inputs of the project, seen: how much of it there is (Header.jsx), what to filter it by (Rail.jsx), and the
// regions side by side (Gallery.jsx). One opens over the page, in the viewer of inputs. The filters, and the one opened, are in the address (browse.js).
import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useStore } from "zustand";
import { Button, Classes, HTMLSelect, InputGroup, Intent, SegmentedControl, Switch, Tag } from "@blueprintjs/core";

import { errorStatus } from "../../api/http";
import { LinkButton, NonIdealState, ViewError } from "../../components/states";
import { usePerson } from "../../hooks/person";
import { useUser } from "../../hooks/server";
import { useUrlText } from "../../hooks/useUrlText";
import { history } from "../../routing/router";
import { updateSelected } from "../../routing/selection";
import { is_typing, modal_open } from "../../utils/keyboard";
import { plural_number } from "../../utils/plural";
import { set_color } from "../../viewers/images/regionProviders";
import { input_link } from "../address";
import { inputAnnotationsKey } from "../annotations";
import { collectionQuery, inputs_path, pretty_name } from "../api";
import { empty_selection, select_all } from "../gridSelection";
import { Page } from "../InputsPage";
import { FiltersButton } from "../FiltersButton";
import { InputViewer } from "../InputViewer";
import { NextPageError } from "../NextPageError";
import { pending_annotations } from "../pendingAnnotations";
import { PickedRegions } from "../PickedRegions";
import { usePreloadedViewer } from "../preload";
import { useInputAnnotations } from "../useAnnotations";
import { close_viewer, open_viewer } from "../viewerHistory";
import { week_words } from "./Activity";
import {
  annotationQuery, annotationsQuery, browse_key, count_filters, defaults, filters_from_query, groupings, kinds, names_set, no_filters, ref_of, sorts,
  summaryQuery, toggled, view_from_query,
} from "./browse";
import { CopyTo } from "./CopyTo";
import { Empty } from "./Empty";
import { Gallery } from "./Gallery";
import { Header } from "./Header";
import { OneSet } from "./OneSet";
import { Rail } from "./Rail";
import { image_size, is_drawn } from "./regionView";
import { ImportDialog } from "./UseIt";
import { draw_into, useSetActions } from "./useSetActions";
import styles from "./page.module.css";

const write = (changes, options) => updateSelected(changes, { defaults, ...options });

// The list as people have changed it since it was loaded: relabeled, moved, or deleted. It isn't asked again: what they fix stays where it was
const useLatest = (project, items, loaded_at) => {
  const queryClient = useQueryClient();
  const person = usePerson();
  const changes = useStore(pending_annotations(queryClient, project, person).store);
  return useMemo(() => {
    const pending = pending_annotations(queryClient, project, person);
    const is_deleted = a => {
      if (pending.is_deleted(a.id)) return true;
      const state = queryClient.getQueryState(inputAnnotationsKey(a.input_id, project));
      return !!state?.data && state.dataUpdatedAt > loaded_at && !state.data.annotations.some(other => other.id === a.id);
    };
    const latest = a => {
      const known = pending.find(a.input_id, a.id);
      return known && known.version >= a.version ? { ...a, ...known, input: a.input, input_id: a.input_id, group_count: a.group_count } : a;
    };
    // `changes` is what `pending` reads: nothing to lay over the list without any
    return { items: changes ? items.map(latest) : items, is_deleted };
  }, [items, loaded_at, changes, project, person, queryClient]);
};

// The sets are those with something that matches, and people's own that have nothing yet: they just made one, or are looking for it. Once something else is filtered
// by, theirs with nothing aren't listed. `groups`: every set they see
const with_empty = (summary, groups, filters, filtered) => {
  if (!summary) return summary;
  const is_wanted = set => filters.sets.some(value => names_set(value, set)) || (set.mine && !set.archived && filtered === filters.sets.length);
  const empty = groups.filter(set => is_wanted(set) && !summary.sets.some(({ id }) => id === set.id)).map(set => ({ ...set, count: 0 }));
  return empty.length > 0 ? { ...summary, sets: [...summary.sets, ...empty] } : summary;
};

// "Select all" loads them, a page after the other
const max_selected = 1000;

const Chips = ({ project, filters, summary, toggle }) => {
  const { data: collection } = useQuery({ ...collectionQuery(filters.collection, undefined, project), enabled: !!filters.collection });
  const chip = (key, text, onRemove, props) => <Tag key={key} minimal round onRemove={onRemove} {...props}>{text}</Tag>;
  const person = value => summary?.people.find(({ user }) => user ? names_set(value, user) : value === 'none')?.user;
  return <>
    {filters.sets.map(value => {
      const set = summary?.sets.find(s => names_set(value, s));
      return chip(`set-${value}`, set?.name ?? 'a set', () => toggle('set', value), { icon: set ? <span className={styles.swatch} style={{ background: set_color(set) }}/> : 'folder-close' });
    })}
    {filters.labels.map(label => chip(`label-${label}`, label, () => toggle('label', label), { icon: 'tag' }))}
    {filters.unlabeled && chip('unlabeled', 'no label', () => write({ unlabeled: '' }), { icon: 'tag' })}
    {filters.types.map(type => chip(`type-${type}`, kinds[type].name, () => toggle('type', type), { icon: kinds[type].icon }))}
    {filters.by.map(value => chip(`by-${value}`, person(value)?.full_name || person(value)?.user_name || (value === 'none' ? 'people who left' : 'someone'), () => toggle('by', value), { icon: 'person' }))}
    {filters.disagree && chip('disagree', 'people disagree', () => write({ disagree: '' }), { icon: 'not-equal-to' })}
    {filters.week && chip('week', week_words(filters.week), () => write({ week: '' }), { icon: 'calendar' })}
    {filters.folder && chip('folder', filters.folder, () => write({ folder: '' }), { icon: 'folder-close' })}
    {filters.collection && chip('collection', collection ? pretty_name(collection.name) : 'a collection', () => write({ collection: '' }), { icon: 'projects' })}
  </>;
};

export const GalleryView = ({ project, query }) => {
  const queryClient = useQueryClient();
  const user = useUser();
  const filters = filters_from_query(query), view = view_from_query(query);
  const filtered = count_filters(filters);
  const toggle = (name, value) => write(toggled(filters, name, value));
  const clear = () => write(no_filters);
  const [search, setSearch] = useUrlText(filters.q, q => write({ q }, { replace: true }), 300);
  const [rail_open, setRailOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const actions = useSetActions(project, undefined, { opens_new: true });

  const counts = useQuery(summaryQuery(project, filters, { every_kind: view.every_kind }));
  const pages = useInfiniteQuery(annotationsQuery(project, filters, view));
  const latest = counts.data;
  const loaded = useMemo(() => (pages.data?.pages ?? []).flatMap(page => page.annotations), [pages.data]);
  const total = pages.data?.pages[0]?.total ?? 0;
  // (others can delete some while people scroll)
  const count = pages.data && !pages.hasNextPage ? loaded.length : Math.max(total, loaded.length);
  const { items, is_deleted } = useLatest(project, loaded, pages.dataUpdatedAt);
  // What people fix stays where it was until they refresh the list: so do the counts, they're about what's shown
  const is_new = !!latest && !!pages.data && !counts.isPlaceholderData && !pages.isPlaceholderData;
  const of_list = JSON.stringify(annotationsQuery(project, filters, view).queryKey.slice(0, 4));
  const [counted, setCounted] = useState(null);
  if (is_new && latest.total === total && counted?.summary !== latest) setCounted({ of_list, summary: latest });
  const differs = is_new && latest.total !== total;
  const summary = with_empty(differs && counted?.of_list === of_list ? counted.summary : latest, actions.group_info.groups, filters, filtered);
  const sets = new Map([...(pages.data?.pages ?? []).flatMap(page => page.sets), ...(summary?.sets ?? [])].map(set => [set.id, set]));
  const set_of = annotation => sets.get(annotation?.group);
  const only_set = filters.sets.length === 1 ? summary?.sets.find(set => names_set(filters.sets[0], set)) : null;

  const declared = [...new Set((summary?.sets ?? []).filter(set => filters.sets.some(value => names_set(value, set))).flatMap(set => set.labels ?? []))];
  // texts and sounds aren't cut out of anything
  const has_drawn = items.some(is_drawn) || !!summary?.types.some(({ type }) => ['bbox', 'polygon', 'point'].includes(type) && (filters.types.length === 0 || filters.types.includes(type)));

  // pages load one after the other until `wanted` is there
  const [wanted, setWanted] = useState(-1);
  const list_key = JSON.stringify(annotationsQuery(project, filters, view).queryKey);
  const [selection, setSelection] = useState(empty_selection);
  const [seen_key, setSeenKey] = useState(list_key);
  // where people go in the viewer while it isn't loaded yet
  const [going, setGoing] = useState(null);
  // how many to select, once they are loaded
  const [selecting, setSelecting] = useState(null);
  if (seen_key !== list_key) {
    setSeenKey(list_key);
    setWanted(-1);
    setSelection(empty_selection);
    setGoing(null);
    setSelecting(null);
  }
  const loadMore = index => setWanted(before => Math.max(before, index ?? loaded.length));
  // (a page that failed would fail again, at once and without end: people say when to retry)
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = pages;
  useEffect(() => {
    if (wanted >= loaded.length && hasNextPage && !isFetching && !isFetchNextPageError) fetchNextPage();
  }, [wanted, loaded.length, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage]);
  const selectable = Math.min(count, max_selected);
  const selectAll = () => {
    if (pages.isPlaceholderData || count === 0) return;
    if (isFetchNextPageError) fetchNextPage();
    setSelecting(selectable);
    loadMore(selectable - 1);
  };
  if (selecting !== null && (loaded.length >= selecting || !hasNextPage || (isFetchNextPageError && !isFetching))) {
    setSelecting(null);
    setSelection(select_all(Math.min(selecting, loaded.length), at => items[at] && !is_deleted(items[at]) ? items[at] : undefined));
  }

  // -- The one opened: ?annotation=. The pages have it, else it's asked for alone
  const opened = query.annotation ?? '';
  const open_index = !opened ? -1 : items.findIndex(a => names_set(opened, a));
  const index = going ?? open_index;
  const alone = useQuery({ ...annotationQuery(project, opened), enabled: !!opened && going === null && open_index < 0 && !pages.isPending });
  const open = at => {
    const annotation = items[at];
    if (annotation) return open_viewer({ annotation: ref_of(annotation) }, { is_open: !!opened, defaults });
    if (isFetchNextPageError) fetchNextPage();
    setGoing(at);
    loadMore(at);
  };
  const arrived = going !== null && items[going] ? ref_of(items[going]) : null;
  if (going !== null && (open_index === going || (isFetchNextPageError && !isFetching))) setGoing(null);
  useEffect(() => {
    if (arrived) write({ annotation: arrived }, { replace: true });
  }, [arrived]);
  // selected in the viewer: it's where people are now, if the list has it
  const onLink = value => value && going === null && items.some(a => names_set(value, a)) ? write({ annotation: value }, { replace: true }) : false;
  const close = () => {
    setGoing(null);
    close_viewer({ annotation: '' }, { defaults });
  };
  // annotated in the viewer: the counts follow, and the list when people ask for it again
  useEffect(() => {
    if (!opened) return undefined;
    return () => { queryClient.invalidateQueries({ queryKey: [...browse_key(project), 'summary'] }); };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- when it closes
  }, [!!opened, project]);
  const changed = differs && !counts.isFetching && !pages.isFetching ? latest.total - total : 0;
  const changed_words = changed < 0 ? filtered ? `${-changed} here ${changed === -1 ? "doesn't" : "don't"} match anymore` : `${-changed} of these ${changed === -1 ? 'was' : 'were'} deleted`
    : filtered ? `${changed} more ${changed === 1 ? 'matches' : 'match'}` : plural_number(changed, 'new annotation');

  const onHover = usePreloadedViewer(project, items.length > 0);
  const me = user?.is_logged ? { id: user.user_id, user_name: user.user_name, full_name: user.full_name } : null;
  const store = useInputAnnotations(project, undefined, {
    user: me, own_set_name: actions.group_info.own_set_name, set_of, onMany: () => queryClient.invalidateQueries({ queryKey: [...browse_key(project), 'summary'] }),
  });
  // Ctrl+Z: what was done to those selected. The viewer has its own, of the image it shows
  const { can_undo, can_redo, undoLast, redoLast } = store;
  useEffect(() => {
    if (opened || !(can_undo || can_redo)) return undefined;
    const onKeyDown = event => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || is_typing(event.target) || modal_open()) return;
      const key = event.key.toLowerCase();
      const redoes = key === 'y' || (key === 'z' && event.shiftKey);
      if (redoes ? !can_redo : key !== 'z' || !can_undo) return;
      event.preventDefault();
      (redoes ? redoLast : undoLast)();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [opened, can_undo, can_redo, undoLast, redoLast]);
  const picked = [...selection.selected.values()].map(a => items.find(item => item.id === a.id) ?? a).filter(a => !is_deleted(a)).map(annotation => ({ input: annotation.input, annotation: { ...annotation, input: annotation.input_id }, frame: image_size(annotation, annotation.input), set_name: set_of(annotation)?.name }));
  const picked_input = picked.length > 0 && picked.every(pick => pick.input.id === picked[0].input.id) ? picked[0].input : null;

  const error = pages.error ?? counts.error;
  if (error && !(pages.data && summary)) {
    // a link with a set they don't see, or that's gone
    const gone = [400, 404].includes(errorStatus(error)) && filtered > 0;
    return <Page><ViewError
      level={1} error={error} what="the annotations" refetch={() => { pages.refetch(); counts.refetch(); }}
      action={gone ? <Button icon="filter-remove" intent={Intent.PRIMARY} text="All the annotations" onClick={clear}/> : undefined}
    /></Page>;
  }
  if (!filtered && summary?.total === 0 && !counts.isPlaceholderData && !opened) return <Page><Empty project={project} signed_out={actions.signed_out} onNew={actions.create} sets={actions.group_info.groups.length}/>{actions.dialogs}</Page>;

  const onOnly = (row, item) => view.group === 'input' ? history.push(input_link(project, item.input))
    : view.group === 'set' ? write({ set: ref_of(set_of(item)), group: '' })
    : write(row.header ? { label: [row.header], unlabeled: '', group: '' } : { label: '', unlabeled: '1', group: '' });
  const alone_one = alone.data?.annotations[0];
  const viewer = index >= 0
    ? { count, index, item_at: at => items[at]?.input, onIndexChange: open, loadMore, linked: ref_of(items[index]) }
    : alone_one ? { count: 1, index: 0, item_at: () => alone_one.input, onIndexChange: () => {}, linked: ref_of(alone_one) }
    : null;
  // the Inputs page filters by one set: it can't say the same as several
  const coverage_linked = filters.sets.length <= 1;
  return <Page className={styles.page}>
    <Header
      project={project} summary={summary} filtered={filtered > 0} set={only_set} filters={filters} actions={actions} onWeek={week => write({ week })} onImport={() => setImporting(true)} linked={coverage_linked}
      every_kind={view.every_kind} onEveryKind={every => write({ coverage: every ? 'all' : '' }, { replace: true })}
    />
    {opened && alone.data?.annotations.length === 0 && <NonIdealState icon="search" title="This annotation isn't here anymore" description="It was deleted, its set was archived, or you don't see it." action={<Button text="Dismiss" onClick={close}/>}/>}
    <div className={styles.layout}>
      <FiltersButton className={styles.rail_toggle} count={filtered} is_open={rail_open} onToggle={setRailOpen}/>
      <Rail project={project} summary={summary} filters={filters} toggle={toggle} setUnlabeled={() => write({ unlabeled: filters.unlabeled ? '' : '1' })} setDisagree={() => write({ disagree: filters.disagree ? '' : '1' })} declared={declared} open={rail_open}/>
      <div className={styles.main}>
        {only_set && <OneSet key={only_set.id} project={project} group={only_set} actions={actions} labels={filters.labels} more={filtered > 1 + filters.labels.length}/>}
        <div className={styles.toolbar}>
          <InputGroup className={styles.search} type="search" leftIcon="search" placeholder="Search labels, reasons, quotes, paths" aria-label="Search annotations" value={search} onChange={setSearch}/>
          <span style={{ flex: 1 }}/>
          <label className={styles.choose}><span className={Classes.TEXT_MUTED}>Sort</span><HTMLSelect value={view.sort} onChange={event => write({ sort: event.target.value })} options={Object.entries(sorts).map(([value, label]) => ({ value, label }))}/></label>
          <HTMLSelect aria-label="Group" value={view.group} onChange={event => write({ group: event.target.value })} options={Object.entries(groupings).filter(([value]) => value || !filters.disagree).map(([value, label]) => ({ value, label }))}/>
          <SegmentedControl size="small" aria-label="Size of the tiles" value={view.tiles} onValueChange={tiles => write({ tiles }, { replace: true })} options={[{ value: 's', label: 'S' }, { value: 'm', label: 'M' }, { value: 'l', label: 'L' }]}/>
          {has_drawn && <Switch role="switch" aria-checked={view.whole} checked={view.whole} label="Whole image" title="Each region in all of its image, instead of cut out of it" style={{ margin: 0 }} onChange={() => write({ whole: view.whole ? '' : '1' }, { replace: true })}/>}
        </div>
        {(filtered > 0 || changed !== 0) && <div className={styles.chips}>
          <Chips project={project} filters={filters} summary={summary} toggle={toggle}/>
          {filtered > 0 && (count > 0 || pages.isPending) && <Button size="small" variant="minimal" text="Clear filters" onClick={() => { setSearch(''); clear(); }}/>}
          {changed !== 0 && <Button size="small" variant="minimal" intent={Intent.PRIMARY} icon="refresh" text={`${changed_words}: refresh the list`} onClick={() => pages.refetch()}/>}
        </div>}
        {pages.isPending || count > 0
          ? <Gallery
              key={`${view.group}`} project={project} items={items} count={pages.isPending ? 24 : count} loadMore={loadMore} set_of={set_of} is_deleted={is_deleted} group={view.group} size={view.tiles} whole={view.whole}
              selection={selection} onSelectionChange={setSelection} onSelectAll={selectAll} one_set={filters.sets.length === 1} onOpen={open} onOnly={onOnly} onHover={onHover} viewed={index >= 0 ? index : null} busy={pages.isPlaceholderData}
            />
          : <NonIdealState
              icon="search" title={only_set && filtered === 1 ? `Nothing in ${only_set.name} yet` : 'No annotation matches'}
              description={only_set && filtered === 1 ? (only_set.can_edit ? 'Open an input, then label it or mark something in it.' : undefined) : filters.q ? <>Nothing has “{filters.q}” with these filters.</> : 'None has all of these filters.'}
              action={only_set && filtered === 1 && only_set.can_edit ? <LinkButton to={inputs_path(project)} role="link" icon="media" text="Browse inputs" onClick={() => draw_into(project, only_set)}/> : <Button icon="filter-remove" text="Clear filters" onClick={() => { setSearch(''); clear(); }}/>}
            />}
        <NextPageError error={isFetchNextPageError ? pages.error : null} what="annotations" retry={() => fetchNextPage()} busy={isFetching} raised={picked.length > 0}/>
        {picked.length > 0 && <div className={`${styles.selection} ${Classes.DARK}`}>
          <PickedRegions
            project={project} ticks={{ picked, clear: () => setSelection(empty_selection) }} style={{ display: 'contents' }} said="selected" wide
            select_all={(selecting !== null || picked.length < selectable - items.slice(0, selectable).filter(is_deleted).length) && <Button
              size="small" variant="minimal" loading={selecting !== null} onClick={selectAll} text={`Select ${count > max_selected ? `the first ${max_selected.toLocaleString('en')}` : `all ${count.toLocaleString('en')}`}`}
              title={`${filtered > 0 ? 'All that match the filters' : 'All of the project'}${count > max_selected ? `: ${count.toLocaleString('en')}. ${max_selected.toLocaleString('en')} at most can be selected at once` : ''} (Ctrl+A)`}
            />}
            copy_to={<CopyTo project={project} picked={picked} set_of={set_of} store={store} actions={actions} user={me}/>}
            editor={{ can_change: pick => pick.annotation.can_edit && !set_of(pick.annotation)?.archived, relabelMany: (picks, labels_of) => store.relabelMany(picks, a => labels_of(a.labels)), removeMany: store.removeMany, label_keys: { keys: only_set?.labels?.length > 0 ? only_set.labels.slice(0, 9) : (summary?.labels ?? []).slice(0, 8).map(({ label }) => label) } }}
          />
          {picked_input && <LinkButton size="small" to={input_link(project, picked_input)} icon="media" variant="minimal" aria-label="Open in Inputs" title={`Open ${picked_input.path} in Inputs`}/>}
        </div>}
      </div>
    </div>
    {viewer && <InputViewer project={project} {...viewer} noun="annotation" onLink={onLink} onClose={close}/>}
    <ImportDialog project={project} name={only_set?.name} isOpen={importing} onClose={() => setImporting(false)}/>
    {actions.dialogs}
  </Page>;
};
