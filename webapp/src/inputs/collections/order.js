// The Collections page's order: by folder, or a flat list by what people look for.
import { match_query } from "../../utils/runFilters";
import { collection_search_text, name_parts, organize_collections } from "../api";

export const sorts = {
  '': 'By folder',
  changed: 'Last changed',
  ran: 'Last run',
  size: 'Most inputs',
  name: 'Name',
};
const time = value => value ? new Date(value).getTime() : 0;
export const changed_at = c => c.updated_at ?? c.created_at;
const compare = {
  changed: (a, b) => time(changed_at(b)) - time(changed_at(a)),
  ran: (a, b) => time(b.last_run?.at) - time(a.last_run?.at),
  size: (a, b) => (b.size ?? 0) - (a.size ?? 0),
  name: () => 0,
};
const by_name = (a, b) => a.name.localeCompare(b.name);

// "night/hard-cases" => "night", null when it's in none
export const folder_of = c => name_parts(c.name).length > 1 ? name_parts(c.name)[0] : null;

// Collections by folder: one level, "night/street/rain" is in "night". A folder of two has its title when it's a word, like "release": people look for
// it. With one, or named "v2", it takes a row to say what the names do: they're with the others, next to each other
const least_in_folder = folder => /\p{L}{3}/u.test(folder) ? 2 : 3;
const by_folder = (collections, shown_above, root) => {
  const folders = new Map();
  for (const c of collections) folders.set(folder_of(c), [...(folders.get(folder_of(c)) ?? []), c]);
  const above = folder => shown_above.filter(c => folder_of(c) === folder).length;
  const is_folder = ([folder, inside]) => folder !== null && inside.length + above(folder) >= least_in_folder(folder) && inside.length > 0;
  const sections = [...folders].filter(is_folder).sort(([a], [b]) => a.localeCompare(b))
    .map(([folder, inside]) => ({ key: `${root}/${folder}`, title: folder, folder, collections: inside, above: above(folder) }));
  const others = [...folders].filter(entry => !is_folder(entry)).flatMap(([, inside]) => inside).sort(by_name);
  return { sections, others };
};

// [{key, title, collections, folder?, above?}]. `folder`: it folds, and names leave it out. `above`: how many more of the folder are pinned or favorites.
// No title: the only section
export const sections_of = (list, project, sort = '') => {
  if (sort) return [{ key: 'all', title: null, collections: [...list].sort((a, b) => compare[sort](a, b) || by_name(a, b)) }];
  const { pinned, favorites, own, ancestors } = organize_collections(list, project);
  const first = [...pinned, ...favorites];
  const rest = collections => collections.filter(c => !first.includes(c));
  const { sections, others } = by_folder(rest(own), first.filter(c => own.includes(c)), `collections/${project}`);
  const found = [
    { key: 'pinned', title: 'Pinned', icon: 'pin', collections: pinned },
    { key: 'favorites', title: 'Favorites', icon: 'heart', collections: favorites },
    ...sections,
    { key: 'others', title: sections.length > 0 ? 'Others' : first.length > 0 ? `All of ${project}` : null, collections: others },
    ...ancestors.map(ancestor => ({ key: `from/${ancestor.project}`, title: `From ${ancestor.project}`, icon: 'folder-shared', collections: rest(ancestor.collections) })),
  ].filter(section => section.collections.length > 0);
  return found.length === 1 && !found[0].folder ? [{ ...found[0], title: found[0].key === 'others' ? null : found[0].title }] : found;
};


// What a search finds, in one list: those named like it first, then those it's only in the description of, or who made them
export const search_collections = (list, search, sort = '') => {
  const matches = match_query(search);
  const found = list.filter(c => matches(collection_search_text(c)));
  const rank = c => matches(c.name) ? 0 : 1;
  return found.sort((a, b) => rank(a) - rank(b) || (compare[sort]?.(a, b) ?? 0) || by_name(a, b));
};
