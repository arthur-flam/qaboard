// Over the gallery: a search, how the regions are sorted, grouped and shown, then what filters them, each with a cross
import { useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Classes, HTMLSelect, InputGroup, SegmentedControl, Switch, Tag } from "@blueprintjs/core";

import { FocusPopover } from "../../components/MenuButton";
import { person } from "../annotations";
import { collectionQuery, pretty_name } from "../api";
import { Swatch } from "../facets";
import { useSearchKey } from "../useSearchKey";
import { week_words } from "./Activity";
import { groupings, kinds, names_set, sorts } from "./browse";
import { useSetColor } from "../pageSets";
import styles from "./page.module.css";

const HowTheyShow = ({ view, filters, has_drawn, write }) => <>
  <label className={styles.choose}><span className={Classes.TEXT_MUTED}>Sort</span><HTMLSelect value={view.sort} onChange={event => write({ sort: event.target.value })} options={Object.entries(sorts).map(([value, label]) => ({ value, label }))}/></label>
  <HTMLSelect aria-label="Group" value={view.group} onChange={event => write({ group: event.target.value })} options={Object.entries(groupings).filter(([value]) => value || !filters.disagree).map(([value, label]) => ({ value, label }))}/>
  <SegmentedControl size="small" aria-label="Size of the tiles" value={view.tiles} onValueChange={tiles => write({ tiles }, { replace: true })} options={[{ value: 's', label: 'S' }, { value: 'm', label: 'M' }, { value: 'l', label: 'L' }]}/>
  {has_drawn && <Switch role="switch" aria-checked={view.uncropped} checked={view.uncropped} label="Whole image" title="Each region in all of its image, instead of cut out of it" style={{ margin: 0 }} onChange={() => write({ uncropped: view.uncropped ? '' : '1' }, { replace: true })}/>}
</>;

// `has_drawn`: some regions are cut out of an image. `children`: before the rest, on phones
export const Toolbar = ({ search, onSearch, children, ...props }) => {
  const search_box = useRef(null), how_button = useRef(null);
  useSearchKey(search_box);
  return <div className={styles.toolbar}>
    <InputGroup
      className={styles.search} type="search" leftIcon="search" placeholder="Search labels, reasons, quotes, paths" aria-label="Search annotations" value={search} onChange={onSearch} inputRef={search_box}
      rightElement={search ? <Button variant="minimal" icon="cross" aria-label="Clear the search" onClick={() => onSearch('')}/> : undefined}
    />
    {children}
    <div className={styles.how}><HowTheyShow {...props}/></div>
    {/* no room for them: behind a button */}
    <FocusPopover button={how_button} className={styles.how_toggle} placement="bottom-end" content={<div className={styles.how_menu}><HowTheyShow {...props}/></div>}>
      <Button ref={how_button} icon="eye-open" endIcon="caret-down" text="View"/>
    </FocusPopover>
  </div>;
};

// What the page is filtered by. `summary`: has the names. `children`: after them
export const Chips = ({ project, filters, summary, toggle, write, children }) => {
  const { data: collection } = useQuery({ ...collectionQuery(filters.collection, undefined, project), enabled: !!filters.collection });
  const set_color = useSetColor();
  const chip = (key, text, onRemove, props) => <Tag key={key} minimal round onRemove={onRemove} {...props}>{text}</Tag>;
  const user_of = value => summary?.people.find(({ user }) => user ? names_set(value, user) : value === 'none')?.user;
  return <div className={styles.chips}>
    {filters.sets.map(value => {
      const set = summary?.sets.find(s => names_set(value, s));
      return chip(`set-${value}`, set?.name ?? 'a set', () => toggle('set', value), { icon: set ? <Swatch color={set_color(set)}/> : 'folder-close' });
    })}
    {filters.labels.map(label => chip(`label-${label}`, label, () => toggle('label', label), { icon: 'tag' }))}
    {filters.unlabeled && chip('unlabeled', 'no label', () => write({ unlabeled: '' }), { icon: 'tag' })}
    {filters.types.map(type => chip(`type-${type}`, kinds[type].name, () => toggle('type', type), { icon: kinds[type].icon }))}
    {filters.by.map(value => chip(`by-${value}`, person(user_of(value)) ?? (value === 'none' ? 'people who left' : 'someone'), () => toggle('by', value), { icon: 'person' }))}
    {filters.disagree && chip('disagree', 'people disagree', () => write({ disagree: '' }), { icon: 'not-equal-to' })}
    {filters.week && chip('week', week_words(filters.week), () => write({ week: '' }), { icon: 'calendar' })}
    {filters.folder && chip('folder', filters.folder, () => write({ folder: '' }), { icon: 'folder-close' })}
    {filters.collection && chip('collection', collection ? pretty_name(collection.name) : 'a collection', () => write({ collection: '' }), { icon: 'projects' })}
    {children}
  </div>;
};
