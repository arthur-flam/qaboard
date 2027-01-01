// What a set shows in both places where it's managed, over its regions (OneSet.jsx) and in the table (SetsView.jsx). `actions`: useSetActions'
import { Button, Icon } from "@blueprintjs/core";

import { SEEN_BY, sharing_summary, sharing_words } from "../annotations";
import { SharingMenu } from "../annotationSetDialogs";

// Who sees it, and who edits it: a menu for who can change it
export const SetSharing = ({ project, group, actions, className }) => {
  const said = <><Icon icon={SEEN_BY.find(s => s.visibility === group.visibility)?.icon} size={12} style={{ marginRight: 6 }}/>{sharing_summary(group)}</>;
  return group.can_share
    ? <SharingMenu group={group} project={project} onShare={actions.share} text={said}/>
    : <span className={className} title={sharing_words(group)}>{said}</span>;
};

export const SetButtons = ({ group, actions }) => group.can_share && <>
  <Button size="small" variant="minimal" icon="edit" aria-label={`Edit ${group.name}`} title="Rename, describe, color" onClick={() => actions.edit(group)}/>
  <Button
    size="small" variant="minimal" icon={group.archived ? 'unarchive' : 'archive'} loading={actions.archiving.includes(group.id)} aria-label={`${group.archived ? 'Bring back' : 'Archive'} ${group.name}`}
    title={group.archived ? 'Bring it back' : 'Archive: hidden from the lists and the images, its annotations are kept'} onClick={() => actions.archive(group, !group.archived)}
  />
</>;
