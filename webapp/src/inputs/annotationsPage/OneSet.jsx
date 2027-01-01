// When one set is filtered: what it's for, whose it is, who sees it, and what to do with it, over its regions
import { useId, useState } from "react";
import { Button, Classes, Tag } from "@blueprintjs/core";

import { group_owner } from "../annotations";
import { Swatch } from "../facets";
import { Word } from "../page";
import { useSetColor } from "../pageSets";
import { SetButtons, SetSharing } from "./SetParts";
import { UseIt } from "./UseIt";
import styles from "./page.module.css";

// Its place, while the set loads: what's below stays where it is
export const OneSetLoading = () => <section className={styles.one_set} aria-busy="true" aria-label="Loading the set">
  <div className={styles.one_set_said}><h2 className={Classes.SKELETON}>Loading the set</h2><p className={Classes.SKELETON}>What it's for</p><p className={Classes.SKELETON}>Whose it is</p></div>
</section>;

// `labels`, `more`: the other filters (UseIt.jsx)
export const OneSet = ({ project, group, actions, labels, more }) => {
  const [using, setUsing] = useState(false);
  const id = useId();
  const color = useSetColor()(group);
  return <section className={styles.one_set} aria-label={`The set ${group.name}`} style={{ '--set-color': color }}>
    <div className={styles.one_set_head}>
      <div className={styles.one_set_said}>
        <h2><Swatch color={color}/>{group.name}{group.archived && <Tag minimal round>archived</Tag>}</h2>
        {group.description
          ? <p className={styles.description}>{group.description}</p>
          : group.can_share && !group.archived && <p className={Classes.TEXT_MUTED}>No description. <Word onClick={() => actions.edit(group, color)}>Say what it's for</Word></p>}
        <p className={`${styles.one_set_who} ${Classes.TEXT_MUTED}`}>
          <span>{group.mine ? 'Yours' : `By ${group_owner(group)}`}</span>
          <SetSharing project={project} group={group} actions={actions}/>
        </p>
      </div>
      <div className={styles.one_set_actions}>
        {!group.archived && <Button size="small" icon="code" endIcon={using ? 'chevron-up' : 'chevron-down'} text="Use it" aria-expanded={using} aria-controls={id} onClick={() => setUsing(!using)} title="In a batch, in a script"/>}
        <SetButtons group={group} actions={actions}/>
      </div>
    </div>
    {using && <UseIt id={id} project={project} group={group} labels={labels} more={more}/>}
  </section>;
};
