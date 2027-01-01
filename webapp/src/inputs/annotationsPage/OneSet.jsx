// When one set is filtered: what it's for, whose it is, who sees it, and what to do with it, over its regions
import { useId, useState } from "react";
import { Button, Classes, Icon, Tag } from "@blueprintjs/core";

import { LinkButton } from "../../components/states";
import { set_color } from "../../viewers/images/regionProviders";
import { group_owner, SEEN_BY, sharing_summary, sharing_words } from "../annotations";
import { SharingMenu } from "../annotationSetDialogs";
import { inputs_path } from "../api";
import { draw_into } from "./useSetActions";
import { UseIt } from "./UseIt";
import styles from "./page.module.css";

// `labels`, `more`: the other filters (UseIt.jsx)
export const OneSet = ({ project, group, actions, labels, more }) => {
  const [using, setUsing] = useState(false);
  const id = useId();
  const seen_icon = SEEN_BY.find(s => s.visibility === group.visibility)?.icon;
  const sharing = <><Icon icon={seen_icon} size={12} style={{ marginRight: 6 }}/>{sharing_summary(group)}</>;
  return <section className={styles.one_set} aria-label={`The set ${group.name}`} style={{ '--set-color': set_color(group) }}>
    <div className={styles.one_set_head}>
      <div className={styles.one_set_said}>
        <h2><span className={styles.swatch} style={{ background: set_color(group) }}/>{group.name}{group.archived && <Tag minimal round>archived</Tag>}</h2>
        {group.description
          ? <p className={styles.description}>{group.description}</p>
          : group.can_share && !group.archived && <p className={Classes.TEXT_MUTED}>No description. <Button size="small" variant="minimal" text="Say what it's for" onClick={() => actions.edit(group)}/></p>}
        <p className={`${styles.one_set_who} ${Classes.TEXT_MUTED}`}>
          <span>{group.mine ? 'Yours' : `By ${group_owner(group)}`}</span>
          {group.can_share ? <SharingMenu group={group} project={project} onShare={actions.share} text={sharing}/> : <span title={sharing_words(group)}>{sharing}</span>}
        </p>
      </div>
      <div className={styles.one_set_actions}>
        {!group.archived && <Button size="small" icon="code" endIcon={using ? 'chevron-up' : 'chevron-down'} text="Use it" aria-expanded={using} aria-controls={id} onClick={() => setUsing(!using)} title="In a batch, in a script"/>}
        {group.can_edit && !group.archived && <LinkButton to={inputs_path(project)} role="link" size="small" icon="draw" text="Annotate in it" title={`Pick an input: what you mark next goes in ${group.name}`} onClick={() => draw_into(project, group)}/>}
        {group.can_share && <>
          <Button size="small" variant="minimal" icon="edit" aria-label={`Edit ${group.name}`} title="Rename, describe, color" onClick={() => actions.edit(group)}/>
          <Button
            size="small" variant="minimal" icon={group.archived ? 'unarchive' : 'archive'} loading={actions.archiving.includes(group.id)} aria-label={`${group.archived ? 'Bring back' : 'Archive'} ${group.name}`}
            title={group.archived ? 'Bring it back' : 'Archive: hidden from the lists and the images, its annotations are kept'} onClick={() => actions.archive(group, !group.archived)}
          />
        </>}
      </div>
    </div>
    {using && <UseIt id={id} project={project} group={group} labels={labels} more={more}/>}
  </section>;
};
