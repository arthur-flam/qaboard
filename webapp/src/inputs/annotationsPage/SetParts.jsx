// What a set shows in both places where it's managed, over its regions (OneSet.jsx) and in the table (SetsView.jsx). `actions`: useSetActions'
import { Button, Icon } from "@blueprintjs/core";

import { SEEN_BY, sharing_summary, sharing_words } from "../annotations";
import { SharingMenu } from "../annotationSetDialogs";
import { useSetColor } from "./SetColors";

// Who sees it, and who edits it: a menu for who can change it
export const SetSharing = ({ project, group, actions, className }) => {
  const said = <><Icon icon={SEEN_BY.find(s => s.visibility === group.visibility)?.icon} size={12} style={{ marginRight: 6 }}/>{sharing_summary(group)}</>;
  return group.can_share
    ? <SharingMenu group={group} project={project} onShare={actions.share} text={said}/>
    : <span className={className} title={sharing_words(group)}>{said}</span>;
};

// The button waits while it's archived, or goes with its row: the focus comes back to it, or to the next row
const keep_focus = async (button, done) => {
  const row = button.closest('tr'), next = row?.nextElementSibling ?? row?.previousElementSibling;
  await done;
  requestAnimationFrame(() => (button.isConnected ? button : next?.querySelector('button'))?.focus({ preventScroll: true }));
};

export const SetButtons = ({ group, actions }) => {
  const set_color = useSetColor();
  return group.can_share && <>
    <Button size="small" variant="minimal" icon="edit" aria-label={`Edit ${group.name}`} title="Rename, describe, color" onClick={() => actions.edit(group, set_color(group))}/>
    <Button
      size="small" variant="minimal" icon={group.archived ? 'unarchive' : 'archive'} loading={actions.archiving.includes(group.id)} aria-label={`${group.archived ? 'Bring back' : 'Archive'} ${group.name}`}
      title={group.archived ? 'Bring it back' : 'Archive: hidden from the lists and the images, its annotations are kept'} onClick={event => keep_focus(event.currentTarget, actions.archive(group, !group.archived))}
    />
  </>;
};
