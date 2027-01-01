// The sets of annotations in the viewer of inputs ("groups" in the code: annotations.js): those with annotations here, which ones show, and the one
// people write in. Their dialogs too: making one, its settings, who sees it.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Intent } from "@blueprintjs/core";

import { usePrefsStore } from "../stores/prefs";
import { toaster } from "../toaster";
import { errorMessage } from "../api/http";
import { ref } from "../publicIds";
import { set_color } from "../viewers/images/regionProviders";
import { file_kind } from "./api";
import { default_draw_group, drawable_groups, is_group_visible, is_own_group, lastSetsQuery, listed_groups, OWN_GROUP, own_group, visibility_key } from "./annotations";

// What QA-Board's sets are called in the preferences that remember which ones people see (shared with run viewers)
const QABOARD_SOURCE = 'qaboard';

// `user`: who's signed in, or null. `group_info`: useAnnotationGroups'. `store`: useInputAnnotations'. `onHidden(ids)`: these sets don't show anymore
export const useSets = ({ project, input, user, group_info, store, onHidden }) => {
  // 'new-group', {edit: group} or {narrow: group, fields} while a dialog shows
  const [dialog, setDialog] = useState(null);
  // the input's (with their counts), and the others users can draw into
  const own = own_group(group_info.own_set_name, user);
  const known = [...store.groups, ...group_info.groups.filter(g => !store.groups.some(s => s.id === g.id))];
  // theirs by default, that the first box makes
  const new_group = group_info.isPending || known.some(g => is_own_group(g, own?.name)) ? null : own;
  const all = new_group ? [...known, new_group] : known;
  const colors = Object.fromEntries(all.map(group => [group.id, set_color(group)]));
  // the one that isn't made yet, once there's a box in it
  const listed = listed_groups(all, store.annotations).filter(group => group.id !== OWN_GROUP || group.shown_count > 0).map(group => ({ ...group, shown_color: colors[group.id] }));
  const group_of = id => listed.find(group => group.id === id) ?? all.find(group => group.id === id) ?? null;

  // -- Which ones show
  const choices = usePrefsStore(state => state.annotationGroups?.[QABOARD_SOURCE]);
  const setChoices = usePrefsStore(state => state.setAnnotationGroups);
  const visible = group => is_group_visible(group, choices);
  const setAllVisible = (groups, shown) => {
    setChoices(QABOARD_SOURCE, Object.fromEntries(groups.map(group => [visibility_key(group), shown])));
    if (!shown) onHidden(groups.map(group => group.id));
  };

  // -- The one they write in: the one picked (remembered for the project, else another project's: it follows people to their other browsers),
  // else theirs with annotations here, or on this kind of file (not one for sounds on a text), else the one their first box makes
  const drawn_into = usePrefsStore(state => state.annotationDrawInto);
  const remember = usePrefsStore(state => state.setAnnotationDrawInto);
  const chose = !!(drawn_into?.[project] ?? drawn_into?.['']);
  const last_query = lastSetsQuery(user?.public_id ?? user?.id, project, file_kind);
  const last_sets = useQuery({ ...last_query, enabled: !!user && !!project && !!input });
  const kind = file_kind(input?.path);
  // theirs on this kind of file, the last one first
  const fits = (last_sets.data ?? []).filter(last => last.kind === kind).map(last => last.set_id);
  // `groups`: those to choose from. `here`: with annotations of the input
  const draw_into_first = (groups, here = groups, chosen = [drawn_into?.[project], drawn_into?.['']]) => default_draw_group(groups, [
    ...chosen,
    ...here.filter(group => group.mine).map(group => group.id),
    ...fits.filter(id => groups.some(group => group.mine && group.id === id)),
  ], group_info.own_set_name);
  const draw_group = draw_into_first(all, store.groups) ?? new_group;
  // The one they wrote in last is for something else, as far as we know: said, with another one (the panel's)
  const elsewhere = [...new Set((last_sets.data ?? []).filter(last => last.set_id === draw_group?.id).map(last => last.kind))];
  const is_unusual = chose && elsewhere.length > 0 && !elsewhere.includes(kind) && !store.groups.some(group => group.id === draw_group.id);
  const usual = is_unusual ? draw_into_first(all, store.groups, []) ?? new_group : null;
  const queryClient = useQueryClient();
  // ...until they use it here, or choose it
  const fits_now = group => queryClient.setQueryData(last_query.queryKey, known => known && !fits.includes(group.id) ? [{ kind, set_id: group.id }, ...known] : known);
  const can_create_groups = !!group_info.can_create && !!user;
  const pickGroup = value => {
    const group = all.find(g => String(g.id) === String(value)) ?? null;
    remember(project, ref(group) ?? value);
    if (!group) return;
    fits_now(group);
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
    shown_ids: new Set(listed.filter(visible).map(group => group.id)),
    setVisible: (group, shown) => setAllVisible([group], shown),
    setAllVisible,
    draw_group,
    // {kinds: those of the files it has annotations of theirs on, usual: the set that would fit this one, or null}, when it has none on this kind
    unusual: is_unusual ? { kinds: elsewhere, usual: usual?.id === draw_group.id ? null : usual } : null,
    drawable: drawable_groups(all),
    can_create_groups,
    can_write: !!draw_group || can_create_groups,
    // which one they write in may not be known yet
    are_loading: group_info.isPending || (!chose && last_sets.isLoading),
    pickGroup,
    drawInto,
    // written in without being picked: it's the last one too. The set the first box makes: once it's made (`made`)
    used: group => {
      if (group.id === OWN_GROUP) return;
      fits_now(group);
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
