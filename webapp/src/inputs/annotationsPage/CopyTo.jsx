// Copies the annotations selected in the gallery to a set: people review others', and keep some in a set of theirs
import { Button, Classes, Menu, MenuDivider, MenuItem, PopoverNext } from "@blueprintjs/core";

import { ref } from "../../publicIds";
import { history } from "../../routing/router";
import { usePrefsStore } from "../../stores/prefs";
import { set_color } from "../../viewers/images/regionProviders";
import { copy_fields, default_draw_group, drawable_groups, group_owner, own_group, OWN_GROUP } from "../annotations";
import { annotations_path } from "./browse";
import { draw_into } from "./useSetActions";
import styles from "./page.module.css";

// The sets people can edit: the one that viewers save in first, or the one that the server makes for them when they have none
const useTargets = (project, { groups, isPending, own_set_name }, user) => {
  const last = usePrefsStore(state => state.annotationDrawInto);
  if (isPending || !user) return [];
  const sets = drawable_groups(groups);
  const first = default_draw_group(sets, [last?.[project], last?.['']], own_set_name) ?? own_group(own_set_name, user);
  return [first, ...sets.filter(set => set.id !== first?.id)].filter(Boolean);
};

// The message is out of the app's router
const SetLink = ({ project, set }) => {
  const path = annotations_path(project, { set: ref(set) });
  return <a href={path} onClick={event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.push(path);
  }}>{set.name}</a>;
};

// `picked`: as PickedRegions.jsx has them. `set_of(annotation)`, `store`: useInputAnnotations'. `actions`: useSetActions'
export const CopyTo = ({ project, picked, set_of, store, actions, user }) => {
  const targets = useTargets(project, actions.group_info, user);
  if (targets.length === 0 && !actions.create) return null;
  const not_in = set => picked.filter(({ annotation }) => annotation.group !== set.id);
  const copy = set => {
    // like in the viewer: the set used last is the first next time
    if (set.id !== OWN_GROUP) draw_into(project, set);
    store.copyMany(not_in(set), set, ({ annotation, frame }) => {
      const fields = copy_fields(annotation, set_of(annotation), set);
      return { ...fields, image_width: fields.image_width ?? frame?.width, image_height: fields.image_height ?? frame?.height };
    }, { link: made => <SetLink project={project} set={made}/> });
  };
  const item = set => {
    const count = not_in(set).length;
    return <MenuItem
      key={set.id} icon={<span className={styles.swatch} style={{ background: set_color(set) }}/>} text={set.name} disabled={count === 0} onClick={() => copy(set)}
      label={count === 0 ? 'they are in it' : set.id === OWN_GROUP ? 'new' : count < picked.length ? `${count} of ${picked.length}` : set.mine ? undefined : `by ${group_owner(set)}`}
      title={count === 0 ? undefined : count < picked.length ? 'The others are in it' : set.id === OWN_GROUP ? 'A set of your own, made with these copies' : set.description || undefined}
    />;
  };
  return <PopoverNext placement="top" content={<Menu aria-label="Copy to" className={`${Classes.DARK} ${styles.copy_to}`}>
    {targets.map(item)}
    {!!actions.create && <>
      {targets.length > 0 && <MenuDivider/>}
      <MenuItem icon="folder-new" text="New set…" onClick={() => actions.create_for(copy, 'Copy to')}/>
    </>}
  </Menu>}>
    <Button size="small" icon="duplicate" endIcon="caret-up" text="Copy to…"/>
  </PopoverNext>;
};
