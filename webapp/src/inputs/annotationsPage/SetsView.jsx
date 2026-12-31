// /<project>/annotations?view=sets: the sets of annotations seen from the project, in a table to manage them: whose each is, how many annotations on how many
// of the project's inputs, who sees it and who edits it (changed right there), its name, its color, archiving it. What's in them: the gallery (GalleryView.jsx).
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Classes, HTMLTable, Icon, InputGroup, Intent, Switch, Tag } from "@blueprintjs/core";

import { errorMessage } from "../../api/http";
import { requestLogin } from "../../components/authentication/login";
import { ViewError, NonIdealState } from "../../components/states";
import { useUrlText } from "../../hooks/useUrlText";
import { Link } from "../../routing/router";
import { updateSelected } from "../../routing/selection";
import { plural_number } from "../../utils/plural";
import { match_query } from "../../utils/runFilters";
import { set_color } from "../../viewers/images/regionProviders";
import { SharingMenu } from "../annotationSetDialogs";
import { group_owner, groupLabelsQuery, max_labels_listed, SEEN_BY, sharing_summary, sharing_words } from "../annotations";
import { annotation_sets_path, inputs_path } from "../api";
import { full_date, relative } from "../dates";
import { Page } from "../InputsPage";
import { annotations_path } from "./browse";
import { Empty } from "./Empty";
import { draw_into, useSetActions } from "./useSetActions";
import { UseIt } from "./UseIt";
import styles from "./SetsView.module.css";


// labels shown first: a set can have hundreds
const some_labels = 30;

// Under a set, when it's open: what it's for, its labels, how to use it
const Details = ({ project, group }) => {
  const { data: labels, isPending, error } = useQuery(groupLabelsQuery(group.id, '', project, { limit: max_labels_listed }));
  const [all, setAll] = useState(false);
  const set = group.public_id ?? group.id;
  const listed = all ? labels : labels?.slice(0, some_labels);
  return <div className={styles.details}>
    {!!group.description && <p className={styles.description}>{group.description}</p>}
    <div>
      <h3>Labels</h3>
      {isPending ? <p className={Classes.SKELETON}>Loading its labels</p>
        : error ? <p>Could not load its labels: {errorMessage(error)}</p>
        : labels.length === 0 ? <p className={Classes.TEXT_MUTED}>None of its regions has a label.</p>
        : <ul className={styles.labels} aria-label={`Labels of ${group.name}`}>
            {listed.map(({ label, count }) => <li key={label}><Link to={annotations_path(project, { set, label })} title={`Its annotations labeled ${label}`}>
              <Tag minimal round className={styles.label}><strong>{label}</strong> {count.toLocaleString('en')}</Tag>
            </Link></li>)}
            {labels.length > listed.length && <li><Button size="small" variant="minimal" text={`+${labels.length - listed.length} more`} onClick={() => setAll(true)}/></li>}
            {all && labels.length >= max_labels_listed && <li className={Classes.TEXT_MUTED}>The {max_labels_listed} most used.</li>}
          </ul>}
    </div>
    {!group.archived && <UseIt project={project} group={group}/>}
  </div>;
};

const Row = ({ project, group, opened, onOpen, archiving, onShare, onEdit, onArchive }) => {
  const open = opened.includes(ref(group));
  const { count = 0, inputs = 0, elsewhere = 0 } = group;
  const seen_icon = SEEN_BY.find(s => s.visibility === group.visibility)?.icon;
  const details_id = `qa-set-${group.id}`;
  return <>
    <tr className={group.archived ? styles.archived : undefined}>
      <td aria-label={group.name}>
        <div className={styles.name}>
          <span className={styles.swatch} style={{ background: set_color(group) }}/>
          <span style={{ minWidth: 0 }}>
            <button type="button" className={styles.toggle} aria-expanded={open} aria-controls={open ? details_id : undefined} title={open ? undefined : 'Its labels, and how to use it'} onClick={() => onOpen(ref(group), !open)}>
              {group.name}<Icon icon={open ? 'chevron-down' : 'chevron-right'} size={12} className={Classes.TEXT_MUTED}/>
            </button>
            {group.archived && <Tag minimal round style={{ marginLeft: 8 }}>archived</Tag>}
            {!group.mine && <span className={Classes.TEXT_MUTED}> by {group_owner(group)}</span>}
            {!!group.description && !open && <span className={`${styles.line} ${Classes.TEXT_MUTED}`}>{group.description}</span>}
          </span>
        </div>
      </td>
      <td>
        {count > 0
          ? <><Link to={annotations_path(project, { set: ref(group) })} title={`See the annotations of ${group.name}`}>{count.toLocaleString('en')}</Link> on <Link to={inputs_path(project, { annotation_set: ref(group) })} title={`The inputs annotated in ${group.name}`}>{plural_number(inputs, 'input')}</Link></>
          : <span className={Classes.TEXT_MUTED}>{elsewhere > 0 ? 'None here' : 'None yet'}</span>}
        {count === 0 && group.can_edit && !group.archived && <> <Link to={inputs_path(project)} onClick={() => draw_into(project, group)} title={`Open an input and press R: your next regions go in ${group.name}`}>Draw in it</Link></>}
        {elsewhere > 0 && <span className={`${styles.line} ${Classes.TEXT_MUTED}`} title={`On inputs that ${project} doesn't have`}>{elsewhere.toLocaleString('en')} in other projects</span>}
      </td>
      <td>
        {group.can_share
          ? <SharingMenu group={group} project={project} onShare={onShare} text={<><Icon icon={seen_icon} size={12} className={styles.seen}/>{sharing_summary(group)}</>}/>
          : <span className={styles.sharing} title={sharing_words(group)}><Icon icon={seen_icon} size={12} className={styles.seen}/>{sharing_summary(group)}</span>}
      </td>
      <td className={Classes.TEXT_MUTED} title={full_date(group.changed_at ?? group.updated_at)}>{relative(group.changed_at ?? group.updated_at)}</td>
      <td className={styles.actions}>
        {group.can_share && <>
          <Button size="small" variant="minimal" icon="edit" aria-label={`Edit ${group.name}`} title="Rename, describe, color" onClick={() => onEdit(group)}/>
          <Button size="small" variant="minimal" icon={group.archived ? 'unarchive' : 'archive'} loading={archiving.includes(group.id)} aria-label={`${group.archived ? 'Bring back' : 'Archive'} ${group.name}`}
            title={group.archived ? 'Bring it back' : "Archive: hidden from the lists and the images, its annotations are kept"} onClick={() => onArchive(group, !group.archived)}/>
        </>}
      </td>
    </tr>
    {open && <tr id={details_id}><td colSpan={5} className={styles.opened}><Details project={project} group={group}/></td></tr>}
  </>;
};

const ref = group => String(group.public_id ?? group.id);

// `searching`: all those found show. Else the sets that only have annotations in other projects are folded
const Sets = ({ title, groups: all, project, searching, opened, ...props }) => {
  const [more, setMore] = useState(false);
  const is_elsewhere = group => !group.count && group.elsewhere > 0 && !opened.includes(ref(group));
  const folded = searching ? [] : all.filter(is_elsewhere);
  const groups = more ? all : all.filter(group => !folded.includes(group));
  if (all.length === 0) return null;
  return <section aria-label={title}>
  <h2>{title} <span className={Classes.TEXT_MUTED}>{all.length}</span></h2>
  {groups.length > 0 && <div className={styles.scroll}>
    <HTMLTable compact className={styles.table}>
      <thead><tr><th>Set</th><th>Annotations</th><th>Who sees and edits it</th><th>Last change</th><th><span className={styles.hidden}>Actions</span></th></tr></thead>
      <tbody>{groups.map(group => <Row key={group.id} group={group} project={project} opened={opened} {...props}/>)}</tbody>
    </HTMLTable>
  </div>}
  {folded.length > 0 && <Button size="small" variant="minimal" icon={more ? 'chevron-down' : 'chevron-right'} aria-expanded={more} text={`${plural_number(folded.length, 'set')} with annotations only in other projects`} onClick={() => setMore(!more)}/>}
  </section>;
};

export const SetsView = ({ project, query }) => {
  // in the address, for links and the back button: ?view=sets&q=&archived=1&open=<public ids>
  const set_address = changes => updateSelected({ view: 'sets', ...changes }, { replace: true, defaults: { q: '', archived: '', open: '' } });
  const archived = query.archived === '1';
  const [search, setSearch] = useUrlText(query.q ?? '', q => set_address({ q }));
  const opened = String(query.open ?? '').split(',').filter(Boolean);
  const onOpen = (id, open) => set_address({ open: (open ? [...opened, id] : opened.filter(other => other !== id)).join(',') });
  const actions = useSetActions(project, { archived, counts: true });
  const { groups, isPending, error, refetch } = actions.group_info;
  if (error) return <Page><ViewError level={1} error={error} refetch={refetch} what="the sets of annotations"/></Page>;
  if (isPending) return <Page aria-busy="true"><h1 className={`${Classes.HEADING} ${Classes.SKELETON}`}>Sets of annotations</h1><p className={Classes.SKELETON}>Loading the sets of annotations</p></Page>;
  if (groups.length === 0 && !archived) return <Page><Empty project={project} signed_out={actions.signed_out} onNew={actions.create}/>{actions.dialogs}</Page>;

  const matcher = match_query(search);
  const found = groups.filter(g => matcher([g.name, g.description, g.mine ? '' : group_owner(g)].filter(Boolean).join(' ')));
  const props = { project, searching: !!search.trim(), opened, onOpen, archiving: actions.archiving, onShare: actions.share, onEdit: actions.edit, onArchive: actions.archive };
  return <Page>
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
      <div style={{ marginRight: 'auto', maxWidth: 720 }}>
        <Link to={annotation_sets_path(project)} className={styles.back}><Icon icon="arrow-left" size={12}/> Annotations</Link>
        <h1 className={Classes.HEADING}>Sets of annotations</h1>
        <p className={`qa-lede ${Classes.TEXT_MUTED}`}>Whose each is, and who sees and edits it. A set is like a folder: <code>labels/road-users</code>, <code>review/flare</code>.</p>
      </div>
      {actions.create && <Button icon="add" intent={Intent.PRIMARY} text="New set…" onClick={actions.create}/>}
      {actions.signed_out && <Button icon="log-in" text="Sign in to make sets and draw" onClick={requestLogin}/>}
    </div>
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <InputGroup type="search" leftIcon="search" placeholder={`Search ${plural_number(groups.length, 'set')}`} aria-label="Search sets" value={search} onChange={setSearch} style={{ minWidth: 280 }}/>
      <Switch role="switch" aria-checked={archived} checked={archived} onChange={() => set_address({ archived: archived ? '' : '1' })} label="Show archived" style={{ margin: 0 }}/>
    </div>
    <Sets title="Your sets" groups={found.filter(g => g.mine)} {...props}/>
    <Sets title="Others' sets" groups={found.filter(g => !g.mine)} {...props}/>
    {found.length === 0 && <NonIdealState icon="search" title="No set matches" description={search ? <>Nothing matches “{search}”</> : undefined}/>}
    {actions.dialogs}
  </Page>;
};
