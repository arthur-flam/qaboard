// What people do with the sets of annotations, from the gallery (OneSet.jsx) and from the table (SetsView.jsx): make one, rename it, say who sees it, archive it.
// The dialogs are the image viewer's (annotationSetDialogs.jsx). Sets are "groups" in the code (annotations.js).
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Intent } from "@blueprintjs/core";

import { errorMessage } from "../../api/http";
import { useUser } from "../../hooks/server";
import { ref } from "../../publicIds";
import { history } from "../../routing/router";
import { usePrefsStore } from "../../stores/prefs";
import { toaster } from "../../toaster";
import { GroupDialog, NarrowAlert, useKeptDialog } from "../annotationSetDialogs";
import { drawable_groups, is_own_group } from "../annotations";
import { inputs_path } from "../api";
import { useAnnotationGroups } from "../useAnnotations";
import { annotations_path, browse_key } from "./browse";

// Regions people draw next go in it
export const draw_into = (project, group) => usePrefsStore.getState().setAnnotationDrawInto(project, ref(group));
// ...in the one named after them. Without it, the viewer proposes one of theirs that fits the file, or makes it: not the one they used last, whatever it's for
export const draw_into_own = (project, { groups, own_set_name }) => {
  const own = drawable_groups(groups).find(group => is_own_group(group, own_set_name));
  usePrefsStore.getState().setAnnotationDrawInto(project, own ? ref(own) : '');
};

// `options`: which sets to list, and with what (annotationGroupsQuery). `opens_new`: the page is about a set once it's made: where nothing else shows that it's there
export const useSetActions = (project, options, { opens_new = false } = {}) => {
  const user = useUser();
  const queryClient = useQueryClient();
  const group_info = useAnnotationGroups(project, options);
  // 'new', {make: what's done with the new set, use_text}, {edit: a set}, or {narrow: a set, fields}: people are asked before others don't see their regions anymore
  const [dialog, setDialog] = useState(null);
  const kept = useKeptDialog(dialog);
  // the sets being archived: a second click would bring them back
  const in_progress = useRef(new Set());
  const [archiving, setArchiving] = useState([]);
  // the page's counts and tiles say the sets' names and colors
  const update = async (group, fields) => {
    const saved = await group_info.update(group, fields);
    queryClient.invalidateQueries({ queryKey: browse_key(project) });
    return saved;
  };
  const change = (group, fields) => update(group, fields).catch(err => {
    toaster.show({ message: `${group.name}: ${errorMessage(err)}`, intent: Intent.WARNING, timeout: 10000 });
    return null;
  });
  const share = async (group, fields) => {
    const narrow = await group_info.hides_from_others(group, fields).catch(() => null);
    if (narrow) return setDialog({ narrow, fields });
    await change(group, fields);
  };
  const archive = async (group, archived) => {
    if (in_progress.current.has(group.id)) return;
    in_progress.current.add(group.id);
    setArchiving([...in_progress.current]);
    const saved = await change(group, { archived });
    in_progress.current.delete(group.id);
    setArchiving([...in_progress.current]);
    if (!saved) return;
    toaster.show({
      message: archived ? <>Archived <strong>{group.name}</strong>. Its annotations are kept.</> : <><strong>{group.name}</strong> is back.</>,
      icon: archived ? 'archive' : 'unarchive', action: { text: 'Undo', onClick: () => change(group, { archived: !archived }) },
    });
  };
  // people make a set to draw in it
  const created = group => {
    draw_into(project, group);
    // (its page says what to do next)
    if (opens_new) history.push(annotations_path(project, { set: ref(group) }));
    toaster.show({
      message: <>Created <strong>{group.name}</strong>. The regions you draw next go in it.</>, intent: Intent.SUCCESS, icon: 'draw', timeout: 10000,
      action: opens_new ? undefined : { text: 'Pick an input', onClick: () => history.push(inputs_path(project)) },
    });
  };
  const dialog_props = { isOpen: kept.isOpen, project, onClose: () => setDialog(null) };
  const dialogs = kept.dialog?.narrow
    ? <NarrowAlert key={kept.key} {...dialog_props} group={kept.dialog.narrow} fields={kept.dialog.fields} onConfirm={() => change(kept.dialog.narrow, kept.dialog.fields)}/>
    : kept.dialog && <GroupDialog
        key={kept.key} {...dialog_props} group_info={{ ...group_info, update }} group={kept.dialog.edit ? kept.dialog.edit : null}
        onCreated={kept.dialog.make ?? created} onUse={kept.dialog.make} use_text={kept.dialog.use_text} onBringBack={taken => update(taken, { archived: false })}
      />;
  return {
    group_info, dialogs, archiving, share, archive,
    // `shown_color`: the one the page gives it
    edit: (group, shown_color) => setDialog({ edit: { ...group, shown_color } }),
    create: !!group_info.can_create && !!user?.is_logged ? () => setDialog('new') : undefined,
    // `make(set)`: with the set they made, or with the one that has this name. `use_text`: "Copy to"
    create_for: (make, use_text) => setDialog({ make, use_text }),
    signed_out: !!user && !user.is_logged,
  };
};
