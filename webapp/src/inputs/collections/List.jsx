// The collections of the page: their covers, or a table. In sections (order.js)
import { useState } from "react";
import { Button, Checkbox, Classes, Colors, HTMLTable, Icon, Menu, MenuDivider, MenuItem, PopoverNext, Tag } from "@blueprintjs/core";

import { Link } from "../../routing/router";
import { usePrefsStore } from "../../stores/prefs";
import { copyWithToast } from "../../utils/clipboard";
import { collection_path, collection_ref, creator_name, is_pinned, members_words, name_parts, pin_label, pretty_name } from "../api";
import { full_date, relative } from "../dates";
import { Cover } from "./Cover";
import { Marked, excerpt, found_in } from "./Marked";
import { changed_at, folder_of } from "./order";
import styles from "./index.module.css";

// who saved the latest version, else who created it
const updater_name = c => c.updated_by?.full_name || c.updated_by?.user_name || creator_name(c);
const is_inherited = (c, project) => c.inherited ?? (!!c.project && c.project !== project);

// "night / hard-cases": the folder is quiet, and left out under its own title
const Name = ({ project, collection: c, folder, search }) => {
  const parts = name_parts(c.name);
  const before = parts.slice(folder && folder_of(c) === folder ? 1 : 0, -1);
  return <Link to={collection_path(project, c)} className={styles.link} title={c.description ? `${c.name}\n${c.description}` : c.name}>
    {before.length > 0 && <><span className={styles.in_folder}><Marked text={before.join(' / ')} search={search}/> /</span>{' '}</>}<Marked text={parts.at(-1)} search={search}/>
  </Link>;
};

const Tags = ({ collection: c, project, own_section }) => <>
  {is_pinned(c) && own_section !== 'pinned' && <Tag minimal icon="pin" title={`Pinned for ${(c.pinned_for ?? []).map(pin_label).join(', ') || 'your team'}`}>pinned</Tag>}
  {c.archived && <Tag minimal icon="archive">archived</Tag>}
  {c.shared === false && <Tag minimal icon="person" title="Only you see it">personal</Tag>}
  {is_inherited(c, project) && !own_section?.startsWith('from/') && <Tag minimal icon="folder-shared" title={`A collection of ${c.project}, a parent project: this project can use it`}>from {c.project}</Tag>}
</>;

const Actions = ({ collection: c, actions, onRename, is_logged }) => <>
  {is_logged && <PopoverNext placement="bottom-end" content={<Menu aria-label={`Actions on ${pretty_name(c.name)}`}>
    <MenuItem icon="duplicate" text="Copy its name" label={collection_ref(c)} onClick={() => copyWithToast(collection_ref(c), { what: 'the name' })}/>
    {c.can_edit !== false && <>
      <MenuDivider/>
      <MenuItem icon="edit" text="Rename or describe…" onClick={() => onRename(c)}/>
      <MenuItem
        icon={c.archived ? 'unarchive' : 'archive'} text={c.archived ? 'Unarchive' : 'Archive'}
        title={c.archived ? 'List it again' : 'Hide it from lists: it keeps working in code and batch files'}
        onClick={() => actions.setArchived(c, !c.archived).catch(() => {})}
      />
    </>}
  </Menu>}>
    <Button size="small" icon="more" aria-label={`Actions on ${pretty_name(c.name)}`}/>
  </PopoverNext>}
  {is_logged && <Button
    size="small" className={c.favorite ? styles.shown : undefined} aria-pressed={!!c.favorite}
    icon={<Icon icon="heart" color={c.favorite ? Colors.RED4 : undefined}/>}
    aria-label={c.favorite ? `Remove ${pretty_name(c.name)} from favorites` : `Add ${pretty_name(c.name)} to favorites`}
    onClick={() => actions.toggleFavorite(c).catch(() => {})}
  />}
</>;

// Its first line, or while people search, where they'd see what was found: in it, or in who made it
const Description = ({ collection: c, search, className }) => {
  const text = (search && c.description?.split('\n').find(line => found_in(line, search).length > 0)) || c.description?.split('\n')[0];
  return text ? <span className={className}><Marked text={search ? excerpt(text, search) : text} search={search}/></span> : null;
};

const Card = ({ project, collection: c, section, search, ...props }) => {
  const who = updater_name(c);
  return <li className={`${styles.card} ${search ? styles.searched : ''}`}>
    <span className={styles.cover}><Cover project={project} collection={c}/></span>
    <span className={styles.about}>
      <Name project={project} collection={c} folder={section.folder} search={search}/>
      <Description collection={c} search={search}/>
      <span className={styles.facts}>{members_words(c)} <span className={Classes.TEXT_MUTED} title="The latest version">· @{c.latest_version}</span></span>
      <span className={Classes.TEXT_MUTED} title={full_date(changed_at(c))}>{relative(changed_at(c))}{who && ` by ${who}`}</span>
      <span className={Classes.TEXT_MUTED} title={c.last_run ? full_date(c.last_run.at) : undefined}>{c.last_run ? `last run ${relative(c.last_run.at)}` : c.last_run === null ? 'no batch ran on it' : ' '}</span>
    </span>
    <span className={styles.tags}><Tags collection={c} project={project} own_section={section.key}/></span>
    <span className={styles.buttons}><Actions collection={c} {...props}/></span>
  </li>;
};

const SectionTitle = ({ section, open, onToggle }) => {
  const count = <span className={styles.count}>{section.collections.length}{section.above > 0 && `, and ${section.above} above`}</span>;
  if (!section.folder) return <>{section.icon && <Icon icon={section.icon} size={14} className={Classes.TEXT_MUTED}/>}{section.title}{count}</>;
  return <button type="button" aria-expanded={open} onClick={onToggle}>
    <Icon icon={open ? 'chevron-down' : 'chevron-right'} size={14} className={Classes.TEXT_MUTED}/>{section.title}{count}
  </button>;
};

// Which folders are open is remembered, with the groups of milestones
const useFolds = expand => {
  const collapsed = usePrefsStore(state => state.milestoneGroupsCollapsed);
  const toggle = usePrefsStore(state => state.toggleMilestoneGroup);
  return { is_open: section => expand || !section.folder || !collapsed[section.key], toggle };
};

export const Covers = ({ sections, expand, ...props }) => {
  const folds = useFolds(expand);
  return <div className={styles.sections}>
    {sections.map(section => <section key={section.key} aria-label={section.title ?? 'Collections'}>
      {section.title && <h2 className={styles.section_title}><SectionTitle section={section} open={folds.is_open(section)} onToggle={() => folds.toggle(section.key)}/></h2>}
      {folds.is_open(section) && <ul className={styles.cards}>{section.collections.map(c => <Card key={c.id} collection={c} section={section} {...props}/>)}</ul>}
    </section>)}
  </div>;
};

const Sorted = ({ by, sort, onSort, children, up = false }) => <th aria-sort={sort === by ? (up ? 'ascending' : 'descending') : undefined}>
  <button type="button" title={sort === by ? 'Back to folders' : undefined} onClick={() => onSort(sort === by ? '' : by)}>
    {children}{sort === by && <Icon icon={up ? 'arrow-up' : 'arrow-down'} size={12}/>}
  </button>
</th>;

const TickAll = ({ of, ticked, onTick, label }) => {
  const count = of.filter(c => ticked.has(c.id)).length;
  return of.length > 0 && <Checkbox aria-label={label} checked={count === of.length} indeterminate={count > 0 && count < of.length} onChange={event => onTick(of, event.target.checked)}/>;
};

export const Table = ({ sections, expand, sort, onSort, project, actions, is_logged, onRename, search }) => {
  const folds = useFolds(expand);
  const [ticked, setTicked] = useState(new Set());
  const all = sections.flatMap(section => section.collections);
  // archived meanwhile, or left out by the search: not archived again without being seen
  const selected = all.filter(c => ticked.has(c.id));
  const editable = list => list.filter(c => c.can_edit !== false && is_logged);
  const tick = (list, on) => setTicked(new Set(on ? [...ticked, ...list.map(c => c.id)] : [...ticked].filter(id => !list.some(c => c.id === id))));
  const archive = archived => {
    actions.archiveAll(selected.filter(c => !!c.archived !== archived), archived);
    setTicked(new Set());
  };
  return <>
    <div className={styles.scroll}>
      <HTMLTable compact className={styles.table} aria-label="Collections">
        <thead><tr>
          <th className={styles.pick}><TickAll of={editable(all)} ticked={ticked} onTick={tick} label="Select them all"/></th>
          <Sorted by="name" sort={sort} onSort={onSort} up>Name</Sorted>
          <th aria-label="Pictures"/>
          <Sorted by="size" sort={sort} onSort={onSort}>What's in it</Sorted>
          <th>Version</th>
          <Sorted by="changed" sort={sort} onSort={onSort}>Last changed</Sorted>
          <Sorted by="ran" sort={sort} onSort={onSort}>Last run</Sorted>
          <th aria-label="Actions"/>
        </tr></thead>
        {sections.map(section => <tbody key={section.key}>
          {section.title && <tr>
            <th className={styles.pick} scope="rowgroup"><TickAll of={editable(section.collections)} ticked={ticked} onTick={tick} label={`Select those of ${section.title}`}/></th>
            <th colSpan={7} scope="rowgroup"><span className={styles.section_title}><SectionTitle section={section} open={folds.is_open(section)} onToggle={() => folds.toggle(section.key)}/></span></th>
          </tr>}
          {folds.is_open(section) && section.collections.map(c => <tr key={c.id} className={search ? styles.searched : undefined}>
            <td className={styles.pick}>{editable([c]).length > 0 && <Checkbox aria-label={`Select ${pretty_name(c.name)}`} checked={ticked.has(c.id)} onChange={event => tick([c], event.target.checked)}/>}</td>
            <td className={styles.name}><div>
              <Name project={project} collection={c} folder={section.folder} search={search}/>
              <Tags collection={c} project={project} own_section={section.key}/>
              <Description collection={c} search={search} className={styles.description}/>
            </div></td>
            <td><Cover project={project} collection={c} small/></td>
            <td>{members_words(c)}</td>
            <td className={Classes.TEXT_MUTED}>@{c.latest_version}</td>
            <td title={full_date(changed_at(c))}>{relative(changed_at(c))}{updater_name(c) && <span className={`${Classes.TEXT_MUTED} ${styles.who}`}> by {updater_name(c)}</span>}</td>
            <td title={c.last_run ? full_date(c.last_run.at) : undefined} className={c.last_run ? undefined : Classes.TEXT_MUTED}>{c.last_run ? relative(c.last_run.at) : c.last_run === null ? 'never' : ''}</td>
            <td className={styles.actions}><Actions collection={c} actions={actions} is_logged={is_logged} onRename={onRename}/></td>
          </tr>)}
        </tbody>)}
      </HTMLTable>
    </div>
    {selected.length > 0 && <div role="region" aria-label="Selected collections" className={`${styles.selection} ${Classes.DARK}`}>
      <strong>{selected.length} selected</strong>
      {selected.some(c => !c.archived) && <Button icon="archive" text="Archive" title="Hides them from lists: they keep working in code and batch files" onClick={() => archive(true)}/>}
      {selected.some(c => c.archived) && <Button icon="unarchive" text="Unarchive" onClick={() => archive(false)}/>}
      <Button variant="minimal" text="Clear" onClick={() => setTicked(new Set())}/>
    </div>}
  </>;
};
