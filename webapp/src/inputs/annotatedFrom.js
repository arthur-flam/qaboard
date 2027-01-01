// Which inputs people were annotating: the search, filters and order of the Inputs page when they last drew into a set. The Annotations page sends them to
// the next one of these (annotationsPage/Header.jsx), else 20 photos picked for today end up among all those of the project.
// In this browser only: it's about what someone is in the middle of, not a preference.
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { parse_query } from "../routing/selection";
import { describe_filters, inputs_filters_from_query, inputs_path } from "./api";

// what chooses some of the inputs, then what else says which are listed, and how
const narrowing = ['q', 'ask', 'similar', 'folder', 'meta', 'recorded', 'modified', 'database'];
const others = ['kind', 'sort', 'origin', 'missing', 'unreachable', 'live'];
const max_sets = 40;

// {[user's id]: {[project]: {[set]: query}}}: people share browsers
export const useAnnotatedFrom = create(persist(() => ({ users: {} }), { name: 'qaboard.annotated-from' }));

const key_of = set => String(set.public_id ?? set.id);

// An annotation was made in the set, from the page people are on
export const note_annotated_from = (user_id, project, set) => {
  if (!user_id || window.location.pathname !== inputs_path(project)) return;
  const query = parse_query(window.location.search);
  const kept = Object.fromEntries([...narrowing, ...others].filter(name => query[name]).map(name => [name, query[name]]));
  const { users } = useAnnotatedFrom.getState(), sets = users[user_id] ?? {};
  const { [key_of(set)]: before, ...rest } = sets[project] ?? {};
  if (JSON.stringify(before) === JSON.stringify(kept)) return;
  useAnnotatedFrom.setState({ users: { ...users, [user_id]: { ...sets, [project]: { ...Object.fromEntries(Object.entries(rest).slice(1 - max_sets)), [key_of(set)]: kept } } } });
};

// {query, name, words}: what they searched, in short, and all of it. `name` is null when they went through all the inputs
export const annotated_from = (users, user_id, project, set) => {
  const query = set && users[user_id]?.[project]?.[key_of(set)];
  if (!query) return null;
  const words = describe_filters(inputs_filters_from_query(query));
  const is_some = narrowing.some(name => query[name]);
  return { query, name: is_some ? query.ask || query.q || query.folder || words[0] || null : null, words: words.join(', ') };
};
