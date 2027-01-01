// Where there's no room for a column of filters next to what they filter (Inputs, Annotations): shows them. `count`: how many are on
import { Button } from "@blueprintjs/core";

export const FiltersButton = ({ count, is_open, onToggle, className }) => <Button
  className={className} icon="filter" endIcon={is_open ? 'chevron-up' : 'chevron-down'}
  text={count ? `Filters (${count})` : 'Filters'} aria-expanded={is_open} onClick={() => onToggle(!is_open)}
/>;
