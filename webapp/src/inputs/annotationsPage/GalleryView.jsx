// /<project>/annotations: what's annotated on the inputs of the project, seen: how much of it there is (Header.jsx), what to filter it by (Rail.jsx), and the
// regions side by side (Gallery.jsx). One opens over the page, in the viewer of inputs. The filters, and the one opened, are in the address (browse.js).
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Intent } from "@blueprintjs/core";

import { errorStatus } from "../../api/http";
import { LinkButton, NonIdealState, ViewError } from "../../components/states";
import { useUser } from "../../hooks/server";
import { useUrlText } from "../../hooks/useUrlText";
import { history } from "../../routing/router";
import { updateSelected } from "../../routing/selection";
import { plural_number } from "../../utils/plural";
import { input_link } from "../address";
import { inputs_path } from "../api";
import { FiltersButton } from "../FiltersButton";
import { InputViewer } from "../LazyViewer";
import { Page, SkipTo } from "../page";
import { PageNotices } from "../PageNotices";
import { PickedRegions } from "../PickedRegions";
import { usePreloadedViewer } from "../preload";
import { SelectAll } from "../SelectAll";
import { useInputAnnotations } from "../useAnnotations";
import { usePaged } from "../usePaged";
import { focus_grid } from "../useTileGrid";
import { annotationsQuery, browse_key, count_filters, defaults, filters_from_query, names_set, no_filters, ref_of, summaryQuery, toggled, view_from_query } from "./browse";
import { CopyTo } from "./CopyTo";
import { Empty } from "./Empty";
import { Gallery } from "./Gallery";
import { Header } from "./Header";
import { OneSet, OneSetLoading } from "./OneSet";
import { Rail } from "./Rail";
import { image_size, is_drawn } from "./regionView";
import { AskedSet, SetColors } from "../pageSets";
import { Chips, Toolbar } from "./Toolbar";
import { ImportDialog } from "./UseIt";
import { max_selected, useGallerySelection } from "./useGallerySelection";
import { useGalleryViewer } from "./useGalleryViewer";
import { useLatest } from "./useLatest";
import { draw_into, useSetActions } from "./useSetActions";
import { useUndoKeys } from "./useUndoKeys";
import styles from "./page.module.css";

const write = (changes, options) => updateSelected(changes, { defaults, ...options });

// The sets are those with something that matches, and people's own that have nothing yet: they just made one, or are looking for it. Once something else is filtered
// by, theirs with nothing aren't listed. `groups`: every set they see
const with_empty = (summary, groups, filters, filtered) => {
  if (!summary) return summary;
  const is_wanted = set => filters.sets.some(value => names_set(value, set)) || (set.mine && !set.archived && filtered === filters.sets.length);
  const empty = groups.filter(set => is_wanted(set) && !summary.sets.some(({ id }) => id === set.id)).map(set => ({ ...set, count: 0 }));
  return empty.length > 0 ? { ...summary, sets: [...summary.sets, ...empty] } : summary;
};

// What's counted now and isn't in the list, in words: what people fix stays where it was until they refresh it. `changed`: how many more, or fewer
const changed_words = (changed, filtered) => changed < 0
  ? filtered ? `${-changed} here ${changed === -1 ? "doesn't" : "don't"} match anymore` : `${-changed} of these ${changed === -1 ? 'was' : 'were'} deleted`
  : filtered ? `${changed} more ${changed === 1 ? 'matches' : 'match'}` : plural_number(changed, 'new annotation');

export const GalleryView = ({ project, query }) => {
  const queryClient = useQueryClient();
  const user = useUser();
  const filters = filters_from_query(query), view = view_from_query(query);
  const filtered = count_filters(filters);
  const toggle = (name, value) => write(toggled(filters, name, value));
  const [search, setSearch] = useUrlText(filters.q, q => write({ q }, { replace: true }), 300);
  const clear = () => { setSearch(''); write(no_filters); };
  const [rail_open, setRailOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const grid = useRef(null);
  const actions = useSetActions(project, undefined, { opens_new: true });

  // -- The list, and the counts: apart, the list doesn't wait for them, and shows without them when they fail
  const counts = useQuery(summaryQuery(project, filters, { every_kind: view.every_kind }));
  const list = annotationsQuery(project, filters, view);
  const list_key = JSON.stringify(list.queryKey);
  const paged = usePaged(list, { rows: 'annotations' });
  const { count, loadMore } = paged;
  const { items, is_deleted } = useLatest(project, paged.items, paged.dataUpdatedAt);
  const latest = counts.data;
  const total = paged.first?.total ?? 0;
  // What people fix stays where it was until they refresh the list: so do the counts, they're about what's shown
  const is_new = !!latest && !!paged.first && !counts.isPlaceholderData && !paged.isPlaceholderData;
  const of_list = JSON.stringify(list.queryKey.slice(0, 4));
  const [counted, setCounted] = useState(null);
  if (is_new && latest.total === total && counted?.summary !== latest) setCounted({ of_list, summary: latest });
  const differs = is_new && latest.total !== total;
  const changed = differs && !counts.isFetching && !paged.isFetching ? latest.total - total : 0;
  const summary = with_empty(differs && counted?.of_list === of_list ? counted.summary : latest, actions.group_info.groups, filters, filtered);
  const not_counted = counts.error && !summary ? { refetch: counts.refetch, busy: counts.isFetching } : null;

  // -- The sets
  const sets = new Map([...(summary?.sets ?? []), ...paged.pages.flatMap(page => page.sets)].map(set => [set.id, set]));
  for (const set of summary?.sets ?? []) sets.set(set.id, set);
  const set_of = annotation => sets.get(annotation?.group);
  const only_set = filters.sets.length === 1 ? summary?.sets.find(set => names_set(filters.sets[0], set)) : null;
  // it's about a set that has nothing yet: what to do is in the middle of the page
  const is_empty_set = !!only_set && filtered === 1 && !paged.isPending && count === 0;
  const declared = [...new Set((summary?.sets ?? []).filter(set => filters.sets.some(value => names_set(value, set))).flatMap(set => set.labels ?? []))];
  // texts and sounds aren't cut out of anything
  const has_drawn = items.some(a => a && is_drawn(a)) || !!summary?.types.some(({ type }) => ['bbox', 'polygon', 'point'].includes(type) && (filters.types.length === 0 || filters.types.includes(type)));

  const { selection, setSelection, selected, ...select } = useGallerySelection({ list_key, paged, items, is_deleted });
  const { viewer, ...viewing } = useGalleryViewer({ project, query, list_key, paged, items, write });
  const onHover = usePreloadedViewer(project, count > 0);

  const me = user?.is_logged ? { id: user.user_id, user_name: user.user_name, full_name: user.full_name } : null;
  const store = useInputAnnotations(project, undefined, {
    user: me, own_set_name: actions.group_info.own_set_name, set_of, onMany: () => queryClient.invalidateQueries({ queryKey: [...browse_key(project), 'summary'] }),
  });
  useUndoKeys(store, !viewing.is_open);

  if (paged.error && !paged.first) {
    // a link with a set they don't see, or that's gone
    const gone = [400, 404].includes(errorStatus(paged.error)) && filtered > 0;
    return <Page><ViewError
      level={1} error={paged.error} what="the annotations" refetch={() => { paged.refetch(); counts.refetch(); }}
      action={gone ? <Button icon="filter-remove" intent={Intent.PRIMARY} text="All the annotations" onClick={clear}/> : undefined}
    /></Page>;
  }
  if (!filtered && summary?.total === 0 && !counts.isPlaceholderData && !viewing.is_open) return <Page><Empty project={project} signed_out={actions.signed_out} onNew={actions.create} sets={actions.group_info.groups.length}/>{actions.dialogs}</Page>;

  const onOnly = (row, item) => view.group === 'input' ? history.push(input_link(project, item.input))
    : view.group === 'set' ? write({ set: ref_of(set_of(item)), group: '' })
    : write(row.header ? { label: [row.header], unlabeled: '', group: '' } : { label: '', unlabeled: '1', group: '' });
  const picked = selected.map(annotation => ({ input: annotation.input, annotation: { ...annotation, input: annotation.input_id }, frame: image_size(annotation, annotation.input), set_name: set_of(annotation)?.name }));
  const picked_input = picked.length > 0 && picked.every(pick => pick.input.id === picked[0].input.id) ? picked[0].input : null;
  const deselect = () => { select.clear(); focus_grid(grid); };
  const editor = {
    can_change: pick => pick.annotation.can_edit && !set_of(pick.annotation)?.archived,
    relabelMany: (picks, labels_of) => store.relabelMany(picks, a => labels_of(a.labels)),
    removeMany: picks => { focus_grid(grid); return store.removeMany(picks); },
    label_keys: { keys: only_set?.labels?.length > 0 ? only_set.labels.slice(0, 9) : (summary?.labels ?? []).slice(0, 8).map(({ label }) => label) },
  };
  return <SetColors sets={[...sets.values()]}><Page className={styles.page}>
    <Header
      project={project} summary={summary} total={paged.first?.total} not_counted={not_counted} filtered={filtered > 0} set={only_set} is_empty_set={is_empty_set} filters={filters} actions={actions} write={write} onImport={() => setImporting(true)}
      // the Inputs page filters by one set: it can't say the same as several
      linked={filters.sets.length <= 1} every_kind={view.every_kind}
    />
    {viewing.is_gone && <NonIdealState icon="search" title="This annotation isn't here anymore" description="It was deleted, its set was archived, or you don't see it." action={<Button text="Dismiss" onClick={viewing.close}/>}/>}
    {count > 0 && <SkipTo what="annotations" onSkip={() => focus_grid(grid)}/>}
    <div className={styles.layout}>
      <Rail project={project} summary={summary} not_counted={!!not_counted} filters={filters} toggle={toggle} write={write} declared={declared} open={rail_open}/>
      <div className={styles.main}>
        {only_set ? <OneSet key={only_set.id} project={project} group={only_set} actions={actions} labels={filters.labels} more={filtered > 1 + filters.labels.length}/>
          : filters.sets.length === 1 && !summary && !not_counted && <OneSetLoading/>}
        <Toolbar search={search} onSearch={setSearch} view={view} filters={filters} has_drawn={has_drawn} write={write}>
          <FiltersButton className={styles.rail_toggle} count={filtered} is_open={rail_open} onToggle={setRailOpen}/>
        </Toolbar>
        {(filtered > 0 || changed !== 0) && <Chips project={project} filters={filters} summary={summary} toggle={toggle} write={write}>
          {filtered > 0 && (count > 0 || paged.isPending) && <Button size="small" variant="minimal" text="Clear filters" onClick={clear}/>}
          {changed !== 0 && <Button size="small" variant="minimal" intent={Intent.PRIMARY} icon="refresh" text={`${changed_words(changed, filtered)}: refresh the list`} onClick={() => paged.refetch()}/>}
        </Chips>}
        {paged.isPending || count > 0
          ? <Gallery
              key={`${view.group}`} grid_ref={grid} project={project} items={items} count={paged.isPending ? 24 : count} loadMore={loadMore} set_of={set_of} is_deleted={is_deleted} group={view.group} size={view.tiles} whole={view.uncropped}
              selection={selection} onSelectionChange={setSelection} onSelectAll={select.selectAll} one_set={filters.sets.length === 1} onOpen={viewing.open} onOnly={onOnly} onHover={onHover} viewed={viewing.viewed} busy={paged.isPlaceholderData}
            />
          : is_empty_set ? <NonIdealState
              icon="draw" title={`Nothing in ${only_set.name} yet`} description={only_set.can_edit ? 'Open an input, then label it or mark something in it.' : undefined}
              action={only_set.can_edit && !only_set.archived ? <LinkButton to={inputs_path(project)} role="link" intent={Intent.PRIMARY} icon="media" text="Browse inputs" onClick={() => draw_into(project, only_set)}/> : undefined}
            />
          : <NonIdealState
              icon="search" title="No annotation matches" description={filters.q ? <>Nothing has “{filters.q}” with these filters.</> : 'None has all of these filters.'}
              action={<Button icon="filter-remove" text="Clear filters" onClick={clear}/>}
            />}
        <PageNotices error={paged.next_error} what="annotations" retry={paged.retryNext} busy={paged.isFetching} raised={picked.length > 0} viewing={viewing.is_open}/>
        {picked.length > 0 && <PickedRegions
          project={project} ticks={{ picked, clear: deselect }} said="selected" in_bar editor={editor}
          more={!select.is_all && <SelectAll
            count={Math.min(count, max_selected)} first={count > max_selected} loading={select.selecting} onSelect={select.selectAll}
            title={count > max_selected ? `${count.toLocaleString('en')} ${filtered > 0 ? 'match the filters' : 'in the project'}: ${max_selected.toLocaleString('en')} at most can be selected at once (Ctrl+A)` : undefined}
          />}
        >
          {picked_input && <LinkButton to={input_link(project, picked_input)} role="link" icon="media" text="Open in Inputs" title={`Open ${picked_input.path} in Inputs`}/>}
          <CopyTo project={project} picked={picked} set_of={set_of} store={store} actions={actions} user={me}/>
        </PickedRegions>}
      </div>
    </div>
    {viewer && <AskedSet value={filters.sets.length === 1 ? filters.sets[0] : ''}><InputViewer project={project} {...viewer} noun="annotation" onClose={viewing.close}/></AskedSet>}
    <ImportDialog project={project} name={only_set?.name} isOpen={importing} onClose={() => setImporting(false)}/>
    {actions.dialogs}
  </Page></SetColors>;
};
