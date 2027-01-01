// Over a collection's inputs: a search of their names, how many there are, and what filters them, each with a cross
import { Button, Classes, InputGroup, Intent, Tag } from "@blueprintjs/core";

import { active_filters } from "./filters";
import styles from "./page.module.css";

// `said`: how many inputs show. `children`: Select all
export const Toolbar = ({ search, onSearch, said, filters, onClear, onClearAll, children }) => {
  const chips = active_filters(filters);
  return <div className={styles.toolbar}>
    <InputGroup
      type="search" leftIcon="search" placeholder="Search its inputs" aria-label="Search the collection's inputs" value={search} onChange={onSearch} className={styles.search}
      rightElement={search ? <Button variant="minimal" icon="cross" aria-label="Clear the search" onClick={() => onSearch('')}/> : undefined}
    />
    <span className={Classes.TEXT_MUTED} aria-live="polite">{said}</span>
    {children}
    {chips.map(({ key, text, clear }) => <Tag key={key} minimal intent={Intent.PRIMARY} onRemove={() => onClear(clear)}>{text}</Tag>)}
    {chips.length > 1 && <Button size="small" variant="minimal" text="Clear" onClick={onClearAll}/>}
  </div>;
};
