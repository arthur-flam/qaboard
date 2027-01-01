// Above the inputs: the search, whether to show those whose runs were deleted, "Check files". "/" goes to the search, Enter and the down arrow from it to the inputs
import { useEffect, useRef } from "react";
import { Button, Classes, Icon, InputGroup, Intent, Switch, Tooltip } from "@blueprintjs/core";

import { looks_like_path } from "../api";
import { useSearchKey } from "../useSearchKey";
import styles from "./page.module.css";

// "2024/night/cam0/scene_040" => "2024/nig…cam0/scene_040": the end of a path tells inputs apart
export const middle = (text, max) => text.length <= max ? text : `${text.slice(0, Math.floor(max / 3))}…${text.slice(text.length - Math.ceil(max * 2 / 3) + 1)}`;

// `asks`: the box is for the smart search. `typed`, `onType`: what's in it. `is_searched`: the inputs listed are those of what's typed. `toResults()`: focuses them
export const Search = ({ asks, typed, onType, is_searched, toResults, children }) => {
  const search_box = useRef(null);
  useSearchKey(search_box);
  // Enter was pressed before the results of what's typed came
  const goes = useRef(false);
  const go = () => {
    goes.current = false;
    if (document.activeElement === search_box.current) toResults();
  };
  useEffect(() => {
    if (is_searched && goes.current) go();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- when they come
  }, [is_searched]);
  const onKeyDown = event => {
    if (!['ArrowDown', 'Enter'].includes(event.key) || event.nativeEvent.isComposing) { goes.current = false; return; }
    event.preventDefault();
    if (is_searched || event.key === 'ArrowDown') go();
    else goes.current = true;
  };
  return <div className={styles.toolbar}>
    <InputGroup
      inputRef={search_box} type="search" leftIcon="search" fill className={styles.search} value={typed} onChange={onType} onKeyDown={onKeyDown}
      placeholder={asks ? 'Find images by what they show, e.g. a pedestrian at night' : 'Search paths, e.g. night street'}
      aria-label={asks ? 'Smart search: what the images show' : 'Search inputs'}
      rightElement={<div className={styles.search_actions}>
        {typed
          ? <Button variant="minimal" icon="cross" aria-label="Clear the search" onClick={() => onType('')}/>
          : <kbd className={`${Classes.KEY} ${styles.key_hint}`} aria-hidden>/</kbd>}
        {asks && <Tooltip content="Smart search: images are found by what they show, the closest first. Search the paths above the folders." placement="bottom">
          <Icon icon="predictive-analysis" className={Classes.TEXT_MUTED} aria-hidden style={{ margin: '0 6px' }}/>
        </Tooltip>}
      </div>}
    />
    {children}
  </div>;
};

// A path typed in the smart search box: searched in the paths, with one click
export const PathsInstead = ({ typed, onSearch }) => looks_like_path(typed) && <div>
  <Button
    variant="minimal" size="small" icon="search" intent={Intent.PRIMARY} onClick={onSearch} text={<>“{middle(typed.trim(), 40)}” looks like a path: search the paths instead</>}
  />
</div>;

// live=0 when off
export const LiveSwitch = ({ live, setFilters }) => <Switch role="switch" aria-checked={live} checked={live} onChange={e => setFilters({ live: e.target.checked ? '1' : '0' })} label="Hide inputs whose runs were deleted"/>;

// `check`: useCheckFiles'
export const CheckFilesButton = ({ check, disabled }) => <Tooltip content="Look for deleted files among the inputs that match: their inputs are hidden until the file is back." placement="bottom">
  <Button icon="search-template" text="Check files" aria-label="Check files" className={styles.check_files} loading={check.running} disabled={disabled} onClick={check.start}/>
</Tooltip>;
