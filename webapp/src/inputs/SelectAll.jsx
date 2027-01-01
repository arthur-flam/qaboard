// "Select all 450": above a list, and in the bar of what's selected (SelectionBar.jsx)
import { AnchorButton, Button, Tooltip } from "@blueprintjs/core";

// `count`: how many it selects, `first`: there are more than that. `too_many`: why they can't all be, if so
export const SelectAll = ({ count, first, onSelect, loading, too_many, ...props }) => {
  const text = `Select ${first ? 'the first' : 'all'}${count > 1 ? ` ${count.toLocaleString('en')}` : ''}`;
  return too_many
    ? <Tooltip content={too_many} placement="top"><AnchorButton variant="minimal" text={text} disabled {...props}/></Tooltip>
    : <Button variant="minimal" text={text} loading={loading} onClick={onSelect} {...props} title={props.title ?? 'Ctrl+A in the grid'}/>;
};
