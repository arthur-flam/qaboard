// What changed in a collection, on its page:
// - the regions whose annotation changed since they were saved (GET /collections/<id>/changed-regions): versions never
//   change, one click saves the next one with the annotations as they are now
// - what a version added, removed, moved and changed of the one before, in short (in full: collections/Compare.jsx)
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import styled from "styled-components";
import { Button, Classes, Intent, Tag } from "@blueprintjs/core";

import { Link } from "../routing/router";
import { errorMessage } from "../api/http";
import { toaster } from "../toaster";
import { Callout } from "../components/headings";
import { plural_number } from "../utils/plural";
import { changedRegionsQuery, collection_ref, input_name, is_conflict, member_key, pretty_name } from "./api";
import { input_link } from "./address";
import { describe_change } from "./annotations";
import { region_name } from "./InputGrid";

// {moved: 2, deleted: 1} => "2 moved, 1 deleted"
export const change_words = { moved: 'moved', relabeled: 'relabeled', described: 'with a new description', deleted: 'deleted' };
const counted = counts => Object.entries(change_words).filter(([key]) => counts?.[key]).map(([key, words]) => `${counts[key]} ${words}`).join(', ');

// What changed of a region, in words: ["Moved to (12, 20)", "Labels: +car −truk"]
const as_annotation = (region, said) => ({ ...region, labels: said?.labels, description: said?.description });
const lines_of = ({ region, changes, now }) => changes.includes('deleted') ? ['Deleted']
  : describe_change({ action: 'update', before: as_annotation(region, region.annotation ?? now), after: as_annotation(now.region, now) });

const List = styled.ul`
  margin: 8px 0 0;
  padding: 0;
  max-height: 240px;
  overflow-y: auto;
  list-style: none;
  font-size: 13px;
  li { padding: 2px 0; overflow-wrap: anywhere; }
`;

// `data`: the server's answer, for the latest version. `onUpdate()`: saves the next version (undefined: they can't)
export const ChangedRegions = ({ project, data, onUpdate }) => {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  if (!data?.total) return null;
  const one = data.total === 1;
  const update = async () => {
    setSaving(true);
    await onUpdate().catch(() => {});
    setSaving(false);
  };
  return <Callout intent={Intent.WARNING} icon="changes" title={`${plural_number(data.total, 'region')} changed since ${one ? 'it was' : 'they were'} saved: ${counted(data.counts)}`}>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
      {onUpdate
        ? <Button size="small" intent={Intent.PRIMARY} icon="refresh" loading={saving} onClick={update} text={one ? 'Update it' : `Update the ${data.total.toLocaleString('en')}`} title="Saves a new version, with their annotations as they are now, without those deleted"/>
        : <span>Who edits the collection can update {one ? 'it' : 'them'}.</span>}
      <Button size="small" variant="minimal" icon={open ? 'chevron-down' : 'chevron-right'} aria-expanded={open} text={one ? 'Which one' : 'Which ones'} onClick={() => setOpen(!open)}/>
      {!!onUpdate && <span className={Classes.TEXT_MUTED} style={{ fontSize: 12 }}>As a new version: this one stays as it is.</span>}
    </div>
    {open && <List aria-label="Regions that changed">
      {data.regions.map(changed => <li key={member_key({ ...changed.input, region: changed.region })}>
        <Link to={input_link(project, changed.input)}>{input_name(changed.input)}</Link> · {region_name(changed.region)}: {lines_of(changed).join('. ')}
      </li>)}
      {data.total > data.regions.length && <li className={Classes.TEXT_MUTED}>and {(data.total - data.regions.length).toLocaleString('en')} more</li>}
    </List>}
  </Callout>;
};

// {data, badge(input)}: the regions of the collection's latest version that changed, and what tiles say of them
export const useChangedRegions = (collection, project, { enabled = true } = {}) => {
  const { data } = useQuery({ ...changedRegionsQuery(collection?.id, collection?.latest_version, project), enabled: enabled && !!collection });
  const by_key = new Map((data?.regions ?? []).map(changed => [member_key({ ...changed.input, region: changed.region }), changed]));
  const badge = input => {
    const changed = input?.region ? by_key.get(input.member_key) : null;
    return changed ? <Tag intent={Intent.WARNING} icon="changes" title={lines_of(changed).join('. ')}>{changed.changes.map(change => change_words[change]).join(', ')} since</Tag> : null;
  };
  return { data: enabled ? data : undefined, badge };
};

export const said_updated = (collection, saved) => toaster.show({ message: <>Saved <strong>{collection_ref(collection, saved?.latest_version)}</strong>, with its regions as they are now</>, intent: Intent.SUCCESS, icon: 'floppy-disk', timeout: 6000 });
export const said_not_updated = (collection, error) => toaster.show({
  message: is_conflict(error) ? `Someone just saved a new version of ${pretty_name(collection.name)}: here it is. Update it if it still needs to.` : `Could not update the regions: ${errorMessage(error)}`,
  intent: Intent.WARNING, icon: 'refresh', timeout: 8000,
});


// "+2 −1, 1 moved, 3 changed" ('' for the first version, or when nothing did; undefined when the server didn't count)
export const version_change = ({ added, removed, moved, changed } = {}) => typeof added !== 'number' ? undefined
  : [
    [added && `+${added.toLocaleString('en')}`, removed && `−${removed.toLocaleString('en')}`].filter(Boolean).join(' '),
    moved && `${moved.toLocaleString('en')} moved`, changed && `${changed.toLocaleString('en')} changed`,
  ].filter(Boolean).join(', ');
