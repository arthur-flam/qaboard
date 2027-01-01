// No input to show: none match, or the project has none yet
import { useQuery } from "@tanstack/react-query";
import { Button, Intent } from "@blueprintjs/core";

import { NonIdealState } from "../../components/states";
import { plural_number } from "../../utils/plural";
import { facetsQuery } from "../api";
import styles from "./page.module.css";

// Nothing has the text typed in its path, but annotations have it as their label: people search for what they see too
const max_labels_offered = 3;
const useLabelsNamed = (project, filters) => {
  const typed = filters.q.trim().toLowerCase();
  // the labels of what the other filters match
  const { data } = useQuery({ ...facetsQuery(project, { ...filters, q: '' }), enabled: !!project && !!typed });
  const found = !typed ? [] : (data?.labels ?? []).filter(({ label }) => label.toLowerCase().includes(typed));
  // the very label first, then the most frequent
  return found.sort((a, b) => (b.label.toLowerCase() === typed) - (a.label.toLowerCase() === typed)).slice(0, max_labels_offered);
};

// `smart`: what the smart search says of those that match. `onClear`: takes the filters off, if any
export const NoMatch = ({ project, filters, setFilters, counted, smart, onClear }) => {
  const labels = useLabelsNamed(project, filters);
  const missing = filters.missing === 'hide' ? counted?.missing ?? 0 : 0, offline = filters.unreachable === 'hide' ? counted?.offline ?? 0 : 0;
  return <NonIdealState
    icon="search"
    title={labels.length > 0 ? <>No path has “{filters.q.trim()}”</> : 'No inputs match'}
    // the filters are the tags above, and what's hidden the buttons below: no sentence that lists them again
    description={smart ? <>None of the {plural_number(smart.matches, 'matching input')} is indexed for smart search yet: the server indexes inputs in the background.</>
      : labels.length > 0 ? 'Annotations have it as their label.' : onClear ? 'Try fewer filters.' : missing + offline > 0 ? 'Every input is hidden.' : undefined}
    action={<div className={styles.nothing}>
      {labels.map(({ label }) => <Button key={label} icon="tag" intent={Intent.PRIMARY} text={`Show the inputs labeled ${label}`} onClick={() => setFilters({ q: '', label })}/>)}
      {!!onClear && <Button icon="filter-remove" text="Clear the filters" onClick={onClear}/>}
      {filters.live && <Button text="Show inputs whose runs were deleted" onClick={() => setFilters({ live: '0' })}/>}
      {missing > 0 && <Button text={`Show the ${missing.toLocaleString('en')} whose file is missing`} onClick={() => setFilters({ missing: 'show' })}/>}
      {offline > 0 && <Button text={`Show the ${offline.toLocaleString('en')} not on the server`} onClick={() => setFilters({ unreachable: 'show' })}/>}
    </div>}
  />;
};

export const NoInputsYet = ({ project, live, setFilters }) => <NonIdealState
  icon="media"
  title="No inputs yet"
  description={<>Inputs show here once runs of {project} use them, e.g. after <code>qa batch</code>, or once you add them before any run: <code>qa inputs add &lt;batch or paths&gt;</code>.{live && <> Inputs whose runs were all deleted are hidden.</>}</>}
  action={live ? <Button text="Show inputs whose runs were deleted" onClick={() => setFilters({ live: '0' })}/> : undefined}
/>;
