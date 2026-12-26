// The references people had on the last commit they compared with several: opening another commit from a list starts from the
// default reference, and we offer them (LastReferences.jsx). We never put them back ourselves: links must show the same to
// everyone, and people wouldn't know why a commit is compared with results they didn't choose there.
// In this tab only, until they're dismissed or replaced: what someone compared yesterday isn't what they do today.
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { reference_colors, references_changes, same_side } from "../selection";

export const useLastReferences = create(persist(
  () => ({ last: null }),
  { name: 'qaboard.last-references', storage: createJSONStorage(() => sessionStorage) },
));
export const forget = () => useLastReferences.setState({ last: null });

// What to remember of what the page shows (useComparison()). null: a single reference, there's nothing to set up again
// Those that follow the reference branch still do: their id stays null.
export const to_remember = ({ project, selected, references, new_commit }) => {
  if (selected.references.length < 2 || references.length !== selected.references.length) return null;
  const colors = reference_colors(selected.references, selected.color_new);
  return {
    project,
    commit: selected.new_commit_id || new_commit?.id || null,
    ref_index: selected.ref_index,
    base: selected.base,
    color_new: selected.color_new,
    references: selected.references
      .map(({ project: side_project, commit_id, batch, filter, label, together }, i) => ({ project: side_project, commit_id, batch, filter, label, together, color: colors[i], name: references[i].display_label }))
      // removed, but the page still has its row
      .filter(side => side.commit_id !== ''),
  };
};
export const remember = last => {
  if (last && JSON.stringify(last) !== JSON.stringify(useLastReferences.getState().last)) useLastReferences.setState({ last });
};

// What to offer on the page shown, or null: { names, changes }. changes: for updateSelected
// Nothing when people already chose: several references, or one that they didn't have.
export const offer = (last, { project, selected, references, new_commit }) => {
  if (!last || last.project !== project || selected.references.length !== 1) return null;
  const id = selected.new_commit_id || new_commit?.id;
  if (!id || !references[0]) return null;
  const [chosen] = selected.references;
  // its id may be the one of the latest commit on the reference branch, or not known yet
  const is_shown = side => same_side(side, chosen) || same_side(side, references[0]);
  if (chosen.commit_id !== null && !last.references.some(is_shown)) return null;
  // the results of this page may be one of those they were compared with
  const is_new = side => same_side(side, { project: selected.new_project, commit_id: id, batch: selected.selected_batch_new, filter: selected.filter_batch_new });
  const kept = last.references.filter(side => !is_new(side));
  if (!kept.some(side => !is_shown(side))) return null;
  const compared = Math.max(0, kept.indexOf(last.references[last.ref_index]));
  return {
    names: kept.map(side => side.name),
    changes: { ...references_changes(kept.map(({ name: _name, ...side }) => side), compared, last.color_new), base: last.base },
  };
};
