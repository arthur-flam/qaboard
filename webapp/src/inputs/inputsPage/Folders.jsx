// Where the inputs are: a tree of the folders of their full paths, from the folder every input is in. The arrow opens a folder to look at what's inside (its
// subfolders are asked for then, counted with the page's other filters); its name filters the inputs to it. Neither moves the tree: users stay where they are.
// Chains of single folders are skipped by the server (a row can be "2024/night"): users don't click through /mnt, /mnt/data...
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Classes, Icon, InputGroup } from "@blueprintjs/core";

import { folder_children, foldersQuery, in_folder, shared_folder } from "../api";
import { CopyPathButtons } from "../CopyPaths";
import { FacetTitle, NotCounted, Note } from "../facets";
import facets from "../facets.module.css";
import styles from "./folders.module.css";

const many_folders = 12;

const FolderPath = ({ path }) => <span className={`${facets.name} ${styles.path} ${Classes.MONOSPACE_TEXT}`}><bdi dir="ltr">{path}</bdi></span>;
// `everything`: no folder in particular
const Folder = ({ icon, name, count, pressed, title, everything, onClick }) => <button type="button" className={`${facets.choice} ${styles.folder}${everything ? ` ${styles.everything}` : ''}`} aria-pressed={pressed} title={title} onClick={onClick}>
  <Icon icon={icon} size={12} className={Classes.TEXT_MUTED}/>
  {name}
  <span className={`${facets.count} ${Classes.TEXT_MUTED}`}>{count.toLocaleString('en')}</span>
</button>;

const FolderNode = ({ node, depth, project, filters, opened, setOpened }) => {
  const selected = filters.folder;
  const is_selected = selected === node.folder;
  // the folder shown is in it: open, unless users closed it
  const open = opened[node.folder] ?? (in_folder(selected, node.folder) && !is_selected);
  const { data, isPending } = useQuery({ ...foldersQuery(project, filters, node.folder), enabled: open });
  const children = folder_children(node.folder, data);
  const empty = open && !isPending && children.length === 0;
  const shared = shared_folder(children.map(child => child.name));
  const inside = (depth + 1) * 14 + 18;
  return <li>
    <div className={styles.row} style={{ paddingLeft: depth * 14 }}>
      <button
        type="button" className={styles.toggle} aria-expanded={open} disabled={empty}
        aria-label={`${open ? 'Hide' : 'Show'} the folders in ${node.name}`}
        title={empty ? 'No subfolders' : open ? 'Hide its folders' : 'Show its folders'}
        onClick={() => setOpened({ ...opened, [node.folder]: !open })}
      >
        <Icon icon={empty ? 'dot' : open ? 'chevron-down' : 'chevron-right'} size={12}/>
      </button>
      <Folder
        icon={open ? 'folder-open' : 'folder-close'} name={<FolderPath path={node.name}/>} count={node.count} pressed={is_selected}
        title={`Show the inputs in ${node.folder}`} onClick={() => node.onSelect(node.folder)}
      />
    </div>
    {open && isPending && <p className={Classes.SKELETON} style={{ margin: `4px 6px 0 ${inside}px`, fontSize: 12 }}>folders</p>}
    {open && children.length > 0 && <ul className={styles.list}>
      {!!shared && <li className={`${facets.name} ${styles.path} ${styles.shared} ${Classes.MONOSPACE_TEXT} ${Classes.TEXT_MUTED}`} title={`All in ${node.folder}/${shared}`} style={{ marginLeft: inside }}><bdi dir="ltr">{shared}</bdi></li>}
      {children.map(child => <FolderNode key={child.folder} node={{ ...child, name: child.name.slice(shared.length), onSelect: node.onSelect }} depth={depth + 1} project={project} filters={filters} opened={opened} setOpened={setOpened}/>)}
    </ul>}
  </li>;
};

// Its first folders are those of the page's count when no folder is picked (the same request), and stay known when one is
export const Folders = ({ project, filters, setFilters }) => {
  const { data, isPending, error, refetch, isFetching } = useQuery(foldersQuery(project, filters, ''));
  // where every input is: the tree's first row, which shows them all
  const root = data?.location ?? '';
  // (they're all right in it: it's not said twice)
  const folders = folder_children('', data).filter(({ folder }) => folder !== root);
  // folder => open or closed, as users chose
  const [opened, setOpened] = useState({});
  // many folders: a filter, and a tree that scrolls, so the metadata stays in view below
  const [folder_search, setFolderSearch] = useState('');
  const shown_folders = folder_search.trim()
    ? folders.filter(f => f.name.toLowerCase().includes(folder_search.trim().toLowerCase()))
    : folders;
  const onSelect = folder => setFilters({ folder });
  const copied = filters.folder || root;
  return <nav aria-label="Folders" className={facets.facet}>
    <FacetTitle title="Folder">
      {!!copied && <CopyPathButtons paths={[copied]} text="" label="Copy the folder's path" what="the folder" variant="minimal" size="small"/>}
    </FacetTitle>
    {isPending
      ? <p className={Classes.SKELETON}>/data/project/folder</p>
      : error && !data ? <NotCounted what="the folders" refetch={refetch} busy={isFetching}/>
      : <>
        {folders.length > many_folders && <InputGroup
          size="small" type="search" leftIcon="filter" placeholder={`Filter ${folders.length.toLocaleString('en')} folders`}
          aria-label="Filter the folders" value={folder_search} onChange={e => setFolderSearch(e.target.value)}
        />}
        <ul className={`${styles.list} ${styles.tree}`}>
          <li>
            <Folder
              icon="folder-open" name={root ? <FolderPath path={root}/> : <span className={facets.name}>All folders</span>} count={data?.total ?? 0} pressed={!filters.folder} everything
              title={root ? `Show the inputs of every folder of ${root}` : 'Show the inputs of every folder'} onClick={() => onSelect('')}
            />
          </li>
          {shown_folders.map(f => <FolderNode key={f.folder} node={{ ...f, onSelect }} depth={0} project={project} filters={filters} opened={opened} setOpened={setOpened}/>)}
        </ul>
        {folder_search && shown_folders.length === 0 && <Note>No folder matches “{folder_search}”</Note>}
        {folders.length >= 1000 && <Note>The first 1,000 folders: search to find the others.</Note>}
      </>}
  </nav>;
};
