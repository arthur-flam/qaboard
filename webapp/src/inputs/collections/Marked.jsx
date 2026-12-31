// What people searched for, in the names and descriptions it was found in
import { highlight_parts } from "../../components/tuning/batchSearch";
import styles from "./index.module.css";

// [[start, end]] of the words of a search in a text, in order, those that touch as one. Words left out ("-old") aren't looked for
export const found_in = (text, search) => {
  const searched = text.toLowerCase();
  const ranges = [];
  for (const word of new Set(search.trim().toLowerCase().replace(/"/g, '').split(/\s+/).filter(word => word && word[0] !== '-')))
    for (let at = searched.indexOf(word); at >= 0; at = searched.indexOf(word, at + word.length)) ranges.push([at, at + word.length]);
  const merged = [];
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
};

// "…the regression of 1.1 was missed": from a few words before what's found, that a long text would cut off
const words_before = 24;
export const excerpt = (text, search) => {
  const [first] = found_in(text, search);
  if (!first || first[0] <= words_before) return text;
  const start = text.indexOf(' ', first[0] - words_before);
  return `…${text.slice(start >= 0 && start < first[0] ? start + 1 : first[0])}`;
};

export const Marked = ({ text, search }) => !search ? text
  : highlight_parts(text, found_in(text, search)).map(({ text: part, matched }, i) => matched ? <mark key={i} className={styles.found}>{part}</mark> : part);
