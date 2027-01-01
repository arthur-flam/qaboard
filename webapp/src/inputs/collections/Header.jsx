// A collection's title: its name, the version shown, what it's for, who saved it and what to check in it, and what people do with all of it
import { Fragment } from "react";
import { Button, Classes, Colors, Icon, Intent, Menu, MenuDivider, MenuItem, PopoverNext, Tag } from "@blueprintjs/core";

import { MenuButton } from "../../components/MenuButton";
import { Link } from "../../routing/router";
import { useUser } from "../../hooks/server";
import { copyLink, copyWithToast } from "../../utils/clipboard";
import { plural_number } from "../../utils/plural";
import { collection_path_with, collection_ref, collections_index_path, creator_name, export_yaml_url, is_inherited, is_pinned_for, members_words, name_parts, pin_key, pin_label } from "../api";
import { full_date, relative } from "../dates";
import { collections_icon } from "../icons";
import { Word } from "../page";
import { filters_words } from "./filters";
import styles from "./page.module.css";

// What a version has. An older server doesn't say it for each
export const version_words = (collection, v) => members_words({ size: v?.size ?? collection.size, regions: v?.regions, region_inputs: v?.region_inputs });

export const Breadcrumb = ({ project, name }) => {
  const parts = name_parts(name);
  return <nav aria-label="Breadcrumb" className={`${styles.breadcrumb} ${Classes.TEXT_MUTED}`}>
    {/* collections have their own page, apart from the inputs */}
    <Link to={collections_index_path(project)}><Icon icon={collections_icon} size={12}/> Collections</Link>
    {parts.length > 1 && <><span aria-hidden>›</span><Link to={`${collections_index_path(project)}?q=${encodeURIComponent(`${parts[0]}/`)}`} title={`The collections in ${parts[0]}`}>{parts[0]}</Link></>}
    <span aria-hidden>›</span>
    <span aria-current="page">{parts.slice(parts.length > 1 ? 1 : 0).join(' / ')}</span>
  </nav>;
};

const VersionMenu = ({ collection, versions, version, onVersion }) => {
  const latest = collection.latest_version, shown = `@${version}${version === latest ? ' · latest' : ''}`;
  return <PopoverNext placement="bottom-start" content={<Menu aria-label="Versions">
    {versions.map(v => <MenuItem
      key={v.version}
      icon={v.version === version ? 'tick' : 'blank'}
      text={<>@{v.version}{v.version === latest && <span className={Classes.TEXT_MUTED}> · latest</span>}</>}
      label={`${version_words(collection, v)} · ${relative(v.created_at)}`}
      title={[v.notes, creator_name(v) && `by ${creator_name(v)}`].filter(Boolean).join('\n')}
      onClick={() => onVersion(v.version)}
    />)}
  </Menu>}>
    {/* its name starts with what it shows: people say it to click it */}
    <Button size="small" endIcon="caret-down" text={shown} aria-label={`${shown}: pick another version`}/>
  </PopoverNext>;
};

// Pin for the user's groups, or everyone on the project (owners)
const PinMenu = ({ collection, my_groups, togglePin }) => {
  const pinned = collection.pinned_for ?? [];
  // groups pinned for, that the server didn't list as the user's
  const others = pinned.filter(g => pin_key(g) !== 'everyone' && !my_groups.some(m => pin_key(m) === pin_key(g)));
  const only_owners = collection.can_pin_everyone === false;
  const item = (group, props) => <MenuItem key={group ? pin_key(group) : 'everyone'} icon={is_pinned_for(collection, group) ? 'tick' : 'blank'} text={group ? pin_label(group) : 'Everyone on the project'} onClick={() => togglePin(collection, group).catch(() => {})} {...props}/>;
  return <Menu aria-label="Pin">
    {item(null, { label: only_owners ? 'owners' : undefined, disabled: only_owners, title: 'Pinned collections are listed first in the sidebar' })}
    {my_groups.length > 0 && <MenuDivider title="My groups"/>}
    {my_groups.map(group => item(group))}
    {others.length > 0 && <MenuDivider title="Also pinned for"/>}
    {others.map(group => item(group, { icon: 'tick' }))}
  </Menu>;
};

// What's on the screen: the version, the filters. Others can't open a personal one: said at once, with what to do
const copy_link = ({ project, collection, version, filters, params, can_share, setShared }) => {
  const filtered_by = filters_words(filters), pinned = version === collection.latest_version ? undefined : version;
  const ref_text = collection_ref(collection, pinned);
  const several = Object.keys(params).length > 1 || Object.keys(filters.meta).length > 1;
  const copied = `Copied the link to the collection${filtered_by ? `, with its filter${several ? 's' : ''}: ${filtered_by}` : ''}`;
  copyLink({
    url: `${window.location.origin}${collection_path_with(project, collection, { version: pinned, ...params })}`,
    text: filtered_by ? `${ref_text}, ${filtered_by}` : ref_text, details: collection.description?.split('\n')[0],
  }, {
    what: 'the link to the collection',
    ...(collection.shared === false ? {
      message: `${copied}. Only you can open it: it's personal.`, icon: 'person', intent: Intent.WARNING, timeout: 10000,
      action: collection.mine && can_share !== false ? { text: 'Share with the project', onClick: () => setShared(collection, true).catch(() => {}) } : undefined,
    } : filtered_by ? { message: copied } : {}),
  });
};

const MoreMenu = ({ project, collection, version, filters, params, can_write, can_share, actions, onRename }) => {
  const personal = collection.shared === false;
  return <Menu>
    <MenuItem icon="link" text="Copy the link" label={filters_words(filters) ? 'with its filters' : undefined} onClick={() => copy_link({ project, collection, version, filters, params, can_share, setShared: actions.setShared })}/>
    <MenuItem icon="duplicate" text="Copy its name" label={<code>{collection_ref(collection, version)}</code>} onClick={() => copyWithToast(collection_ref(collection, version), { what: 'the name' })}/>
    <MenuItem icon="download" text="Download a batch file" href={export_yaml_url(collection, version)} download/>
    {can_write && <MenuDivider/>}
    {can_write && <MenuItem icon="edit" text="Rename or describe…" onClick={() => onRename('name')}/>}
    {/* who sees it: its creator decides, sharing needs the developer role (the server says so if not) */}
    {collection.mine && can_share !== false && <MenuItem
      icon={personal ? 'people' : 'person'}
      text={personal ? 'Share with the project' : 'Make personal'}
      title={personal ? 'Everyone on the project sees it, in lists and in their batches' : 'Only you will see it: batches of others that use it will fail'}
      onClick={() => actions.setShared(collection, personal).catch(() => {})}
    />}
    {can_write && <MenuItem
      icon={collection.archived ? 'unarchive' : 'archive'}
      text={collection.archived ? 'Unarchive' : 'Archive'}
      title={collection.archived ? 'List it again' : 'Hide it from lists: it keeps working in code and batch files'}
      onClick={() => actions.setArchived(collection, !collection.archived).catch(() => {})}
    />}
  </Menu>;
};

// `shown`: the version shown, as the server gives it. `checks`: what's to check in it (Composition.jsx). `to_annotate`: how many of its inputs have no annotation
export const Header = ({ project, collection, versions, version, shown, checks, filters, params, my_groups, can_write, can_share, actions, onVersion, onUse, onRename, onAnnotate, to_annotate, finding, onEdit, editing, edit_button }) => {
  const user = useUser();
  const saved_at = shown.created_at ?? collection.created_at;
  const is_other_project = is_inherited(collection, project);
  return <header className={styles.header}>
    <div className={styles.about}>
      <div className={styles.title}>
        <h1 id="collection-title" className={Classes.HEADING}>
          {/* the project only when it's another's: the sidebar and breadcrumb say which project this is */}
          {is_other_project && <span className={`${styles.owner} ${Classes.TEXT_MUTED}`}>{collection.project}:</span>}
          {name_parts(collection.name).map((part, i) => <Fragment key={i}>{i > 0 && <span className={styles.separator}> / <wbr/></span>}{part}</Fragment>)}
        </h1>
        <VersionMenu collection={collection} versions={versions} version={version} onVersion={onVersion}/>
        {collection.archived && <Tag intent={Intent.WARNING} icon="archive">archived</Tag>}
        {collection.shared === false && <Tag minimal icon="person" title="Only you see it, in your lists and your batches">personal</Tag>}
        {(collection.pinned_for ?? []).map(g => <Tag key={pin_key(g)} minimal icon="pin" title="Listed first">{pin_label(g)}</Tag>)}
      </div>
      {!!collection.description && <p className={styles.description}>{collection.description}</p>}
      <p className={`${styles.meta} ${Classes.TEXT_MUTED}`}>
        <strong>{version_words(collection, shown)}</strong> · <span title={full_date(saved_at)}>
          {versions.length > 1 ? 'saved' : 'created'} by {creator_name(shown) ?? creator_name(collection) ?? 'someone'} {relative(saved_at)}
        </span>
        {is_other_project && <> · from the parent project <strong>{collection.project}</strong></>}
        {!collection.description && can_write && <> · <Word onClick={() => onRename('description')}>Say what it's for</Word></>}
        {checks.map(({ key, words, title, pressed, onClick }) => <Fragment key={key}> · <Word title={title} aria-pressed={pressed} onClick={onClick}>{words}</Word></Fragment>)}
      </p>
    </div>
    <div className={styles.actions}>
      <Button intent={Intent.PRIMARY} icon="code" text="How to run on it" onClick={onUse} title="In a batch, from Python or the shell"/>
      {/* there before we know how many, or when we can't (the server finds the next one), and with none left: the others stay where they are */}
      {user.is_logged && <Button
        icon="draw" text="Annotate" disabled={editing || to_annotate === 0} loading={finding} onClick={onAnnotate}
        title={to_annotate === 0 ? 'All of these inputs have annotations' : to_annotate ? `Opens the first of the ${plural_number(to_annotate, 'input')} without annotations` : 'Opens the first input without annotations'}
      />}
      {/* they stay in place: a second click would open what slides under the pointer */}
      {can_write && <Button ref={edit_button} icon="edit" text="Edit" disabled={editing} onClick={onEdit} title="Remove or add inputs, then save a new version"/>}
      {can_write && collection.shared !== false && <PopoverNext placement="bottom-end" content={<PinMenu collection={collection} my_groups={my_groups} togglePin={actions.togglePin}/>}>
        <Button icon="pin" aria-label="Pin" title="Pin it for a group, or everyone: it's listed first in their sidebar"/>
      </PopoverNext>}
      {user.is_logged && <Button
        icon={<Icon icon="heart" color={collection.favorite ? Colors.RED4 : undefined}/>}
        aria-label={collection.favorite ? 'Favorite' : 'Add to favorites'}
        title={collection.favorite ? 'Remove from your favorites' : 'Add to your favorites'}
        aria-pressed={!!collection.favorite}
        onClick={() => actions.toggleFavorite(collection).catch(() => {})}
      />}
      <MenuButton placement="bottom-end" icon="more" aria-label="More actions" menu={<MoreMenu project={project} collection={collection} version={version} filters={filters} params={params} can_write={can_write} can_share={can_share} actions={actions} onRename={onRename}/>}/>
    </div>
  </header>;
};
