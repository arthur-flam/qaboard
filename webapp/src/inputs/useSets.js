// The sets of annotations in the viewer of inputs ("groups" in the code: annotations.js): those with annotations here, which ones show, and the one
// people write in. Their dialogs too: making one, its settings, who sees it.
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Intent } from "@blueprintjs/core";

import { usePrefsStore } from "../stores/prefs";
import { toaster } from "../toaster";
import { errorMessage } from "../api/http";
import { ref } from "../publicIds";
import { distinct_colors } from "../viewers/images/regionProviders";
import { file_kind } from "./api";
import { default_draw_group, drawable_groups, group_owner, is_group_visible, is_own_group, lastSetsQuery, listed_groups, OWN_GROUP, own_group, visibility_key } from "./annotations";
import { names_set } from "./annotationsPage/browse";
import { useAskedSet, usePageColors } from "./pageSets";

// What QA-Board's sets are called in the preferences that remember which ones people see (shared with run viewers)
const QABOARD_SOURCE = 'qaboard';

// The sets they wrote in last, and on which kinds of files. `fits`: on this one's kind, the last one first
const useLastSets = (project, input, user) => {
  const queryClient = useQueryClient();
  const kind = file_kind(input?.path);
  const query = lastSetsQuery(user?.public_id ?? user?.id, project, file_kind);
  const { data = none, isLoading } = useQuery({ ...query, enabled: !!user && !!project && !!input });
  const fits = data.filter(last => last.kind === kind).map(last => last.set_id);
  return {
    isLoading,
    fits,
    kinds_in: id => [...new Set(data.filter(last => last.set_id === id).map(last => last.kind))],
    // they chose it for this kind too, or used it
    add: group => queryClient.setQueryData(query.queryKey, known => known && !fits.includes(group.id) ? [{ kind, set_id: group.id }, ...known] : known),
  };
};
const none = [];

// The input's sets (`groups`, with their counts), and the others users can draw into: {all, listed: those the panel lists, colors, group_of(id)}.
// `page_colors`: what the page under the viewer gives them (pageSets.jsx)
const sets_of_input = ({ groups, others, new_group, annotations, page_colors }) => {
  const all = [...groups, ...others.filter(g => !groups.some(s => s.id === g.id)), ...(new_group ? [new_group] : [])];
  const colors = Object.fromEntries(distinct_colors(all, page_colors ?? undefined));
  // the one that isn't made yet, once there's a box in it
  const listed = listed_groups(all, annotations).filter(group => group.id !== OWN_GROUP || group.shown_count > 0).map(group => ({ ...group, shown_color: colors[group.id] }));
  return { all, listed, colors, group_of: id => listed.find(group => group.id === id) ?? all.find(group => group.id === id) ?? null };
};

// `user`: who's signed in, or null. `group_info`: useAnnotationGroups'. `store`: useInputAnnotations'. `onHidden(ids)`: these sets don't show anymore
export const useSets = ({ project, input, user, group_info, store, onHidden }) => {
  // 'new-group', {edit: group} or {narrow: group, fields} while a dialog shows
  const [dialog, setDialog] = useState(null);
  const choices = usePrefsStore(state => state.annotationGroups?.[QABOARD_SOURCE]);
  const setChoices = usePrefsStore(state => state.setAnnotationGroups);
  const own_name = group_info.own_set_name;
  const page_colors = usePageColors();
  // (by hand: the viewer draws all its regions again when what colors them and says which show is another object, which the compiler doesn't
  // promise in a function with this many closures)
  const own = useMemo(() => own_group(own_name, user), [own_name, user]);
  // theirs by default, that the first box makes
  const new_group = group_info.isPending || [...store.groups, ...group_info.groups].some(g => is_own_group(g, own?.name)) ? null : own;
  const { all, listed, colors, group_of } = useMemo(
    () => sets_of_input({ groups: store.groups, others: group_info.groups, new_group, annotations: store.annotations, page_colors }),
    [store.groups, group_info.groups, new_group, store.annotations, page_colors],
  );
  const shown_ids = useMemo(() => new Set(listed.filter(group => is_group_visible(group, choices)).map(group => group.id)), [listed, choices]);

  // -- Which ones show
  // (none: a set just made, that a list asked for before doesn't have yet)
  const visible = group => !group || is_group_visible(group, choices);
  const setAllVisible = (groups, shown) => {
    setChoices(QABOARD_SOURCE, Object.fromEntries(groups.map(group => [visibility_key(group), shown])));
    if (!shown) onHidden(groups.map(group => group.id));
  };

  // -- The one they write in: the one their page is about, until they pick another one here. Else the one picked (remembered for the project, else
  // another project's: it follows people to their other browsers), else theirs with annotations here, or on this kind of file (not one for sounds on
  // a text), else the one their first box makes
  const asked_name = useAskedSet();
  const [left_name, setLeftName] = useState(null);
  const asked_group = asked_name ? all.find(group => names_set(asked_name, group)) ?? null : null;
  const asked = asked_name !== left_name && asked_group?.can_edit && !asked_group.archived ? asked_group : null;
  const drawn_into = usePrefsStore(state => state.annotationDrawInto);
  const remember = usePrefsStore(state => state.setAnnotationDrawInto);
  const last = useLastSets(project, input, user);
  const remembers = drawn_into?.[project] ?? drawn_into?.[''];
  const chose = !!asked || !!remembers;
  // `groups`: those to choose from. `here`: with annotations of the input. `remembered`: may be the one picked
  const draw_into_first = (groups, { here = groups, remembered = true } = {}) => default_draw_group(groups, [
    ...(remembered ? [drawn_into?.[project], drawn_into?.['']] : []),
    ...here.filter(group => group.mine).map(group => group.id),
    ...last.fits.filter(id => groups.some(group => group.mine && group.id === id)),
  ], group_info.own_set_name);
  const draw_group = asked ?? draw_into_first(all, { here: store.groups }) ?? new_group;
  // The one they wrote in last is for something else, as far as we know: said, with another one (the panel's). Not when they just asked for it
  const elsewhere = last.kinds_in(draw_group?.id);
  const is_unusual = !!remembers && !asked && remembers !== OWN_GROUP && elsewhere.length > 0 && !last.fits.includes(draw_group.id) && !store.groups.some(group => group.id === draw_group.id);
  const usual = is_unusual ? draw_into_first(all, { here: store.groups, remembered: false }) ?? new_group : null;
  const can_create_groups = !!group_info.can_create && !!user;
  // which one they write in may not be known yet
  const are_loading = group_info.isPending || (!chose && last.isLoading);
  // Their page is about a set that they can't write in: they're told where what they mark goes instead, once
  const told = useRef('');
  useEffect(() => {
    if (!asked_name || asked || !draw_group || !user || are_loading || store.isPending || told.current === asked_name || asked_name === left_name) return;
    told.current = asked_name;
    const why = !asked_group ? "You can't annotate in the set of this page" : asked_group.archived ? `${asked_group.name} is archived` : `Only ${group_owner(asked_group)} edits ${asked_group.name}`;
    store.say(`${why}: what you mark goes in ${draw_group.name}`);
  });
  const pickGroup = value => {
    const group = all.find(g => String(g.id) === String(value)) ?? null;
    setLeftName(asked_name);
    remember(project, ref(group) ?? value);
    if (!group) return;
    last.add(group);
    if (!visible(group)) setAllVisible([group], true);
  };
  // Draws into a set they can edit that the project doesn't list yet
  const drawInto = group => {
    group_info.add(group);
    pickGroup(group.id);
  };

  // Who sees a set and who edits it (`fields`: {visibility} or {editors}). Told first when others annotated in it, and
  // wouldn't see it anymore. The set that isn't made yet is made, as asked.
  const share = async (group, fields, { told = false } = {}) => {
    if (group.id === OWN_GROUP) {
      const made = await group_info.create({ name: group.name, visibility: 'everyone', ...fields });
      return pickGroup(made.id);
    }
    const narrow = told ? null : await group_info.hides_from_others(group, fields);
    if (narrow) return setDialog({ narrow, fields });
    await group_info.update(group, fields);
  };

  return {
    // (the one they write in first: it doesn't move when it gets its first region)
    groups: [...listed.filter(group => group.id === draw_group?.id), ...listed.filter(group => group.id !== draw_group?.id)],
    group_of,
    colors,
    visible,
    shown_ids,
    setVisible: (group, shown) => setAllVisible([group], shown),
    setAllVisible,
    draw_group,
    // {kinds: those of the files it has annotations of theirs on, usual: the set that would fit this one, or null}, when it has none on this kind
    unusual: is_unusual ? { kinds: elsewhere, usual: usual?.id === draw_group.id ? null : usual } : null,
    drawable: drawable_groups(all),
    can_create_groups,
    can_write: !!draw_group || can_create_groups,
    are_loading,
    pickGroup,
    drawInto,
    // written in without being picked: it's the last one too. The set the first box makes: once it's made (`made`)
    used: group => {
      if (group.id === OWN_GROUP) return;
      last.add(group);
      if (drawn_into?.[project] !== String(ref(group))) remember(project, ref(group));
    },
    // unless they picked another one meanwhile
    made: group => {
      if (usePrefsStore.getState().annotationDrawInto?.[project] === drawn_into?.[project]) pickGroup(group.id);
    },
    // where to save what a set refused, among `groups`
    instead: groups => draw_into_first(groups) ?? own,
    // a set they archived, whose name they want again
    bringBack: async group => drawInto(await group_info.update(group, { archived: false })),
    share: (...args) => share(...args).catch(error => { toaster.show({ message: errorMessage(error), intent: Intent.WARNING, timeout: 10000 }); }),
    dialog,
    setDialog,
  };
};
