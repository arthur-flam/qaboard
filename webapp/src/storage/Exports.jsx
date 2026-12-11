// Storage usage > Exports: the folders "Export" wrote, the zips it prepared, the folders it wrote in projects' buckets
// and those agents wrote on team machines, who they belong to, how much they take, and deleting them. Those being made
// show their state, then a Download button (zips), their s3:// URL (buckets) or their folder (agents).
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Checkbox, Classes, HTMLSelect, HTMLTable, Icon, Intent, Tag, Tooltip } from "@blueprintjs/core";

import { errorMessage } from "../api/http";
import { toaster } from "../toaster";
import { Link, useRouter } from "../router";
import { Time } from "../settings/format";
import { Loading, QueryError, NonIdealState } from "../components/states";
import { copyWithToast } from "../utils/clipboard";
import { useSharedPaths } from "../hooks";
import { exportsQuery, deleteExports, measureExport } from "./api";
import { formatBytes, formatNumber, plural, SizeBar, Path } from "./format";
import { ref } from '../publicIds';
import { Callout } from "../components/headings";
import { ExportStateTag, DownloadButton, is_active, is_on_agent, AgentPath } from "../export/ExportLater";


// Exports are hard links by default: the files are the runs' files, under another name
export const LinkedTag = ({ item }) => item.linked_bytes > 0 && <Tooltip
  content={<span style={{ display: 'block', maxWidth: 340 }}>
    {formatBytes(item.linked_bytes)} are links to runs' files, not copies: they take space once, and are only freed when both the export and the runs are deleted.
  </span>}
  hoverOpenDelay={200}
>
  <Tag minimal icon="link">{item.linked_bytes >= item.bytes ? 'Links to the runs' : `${formatBytes(item.linked_bytes)} linked`}</Tag>
</Tooltip>;

const sort_options = [
  { value: 'size', label: 'Biggest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'newest', label: 'Newest first' },
];

// Exports found by a scan in a folder QA-Board didn't make: deleting them deletes what else is there
const ChosenFolderTag = () => <Tooltip
  content={<span style={{ display: 'block', maxWidth: 340 }}>
    A storage scan found this export in a folder someone chose, not one QA-Board made. Deleting it deletes everything in
    the folder, so only admins, or who owns all its files, can delete it.
  </span>}
  hoverOpenDelay={200}
>
  <Tag minimal intent={Intent.WARNING} icon="folder-shared">In a folder someone chose</Tag>
</Tooltip>;

// zips QA-Board prepared, folders in buckets and on agents' machines aren't folders of the server: no path to copy or measure
const is_folder = item => (item.destination ?? 'folder') === 'folder';

export const ExportsView = ({ filters, me }) => {
  const queryClient = useQueryClient();
  const shared_paths = useSharedPaths();
  const [sort, setSort] = useState('size');
  const [selected, setSelected] = useState(new Map());
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  // ?export=<id>: the one the email or the export dialog links to
  const { location } = useRouter();
  const linked = new URLSearchParams(location.search).get('export');
  // while zips are being prepared, their state changes
  const { data, isPending, error, refetch, isFetching } = useQuery({
    ...exportsQuery(filters, sort),
    refetchInterval: query => (query.state.data?.exports ?? []).some(is_active) ? 3000 : false,
  });
  if (isPending) return <Loading label="Loading the exports"/>;
  if (error) return <QueryError error={error} refetch={refetch} what="the exports"/>;
  const exports = data.exports;
  const max = Math.max(0, ...exports.map(e => e.bytes ?? 0));
  const mine = item => me.is_admin || item.owner === me.user_name || item.created_by === me.user_name;
  const toggle = item => setSelected(current => {
    const next = new Map(current);
    if (next.has(item.id)) next.delete(item.id);
    else next.set(item.id, item);
    return next;
  });
  const picked = [...selected.values()];
  const picked_bytes = picked.reduce((sum, e) => sum + (e.bytes ?? 0), 0);
  const picked_linked = picked.reduce((sum, e) => sum + (e.linked_bytes ?? 0), 0);
  const picked_chosen = picked.filter(e => e.in_chosen_folder);
  // agents' exports: QA-Board forgets them (and stops those being written), their files stay on the agent's machine
  const picked_on_agents = picked.filter(is_on_agent);
  // others exported into these folders too: deleting them deletes their exports
  const picked_others = [...new Set(picked.flatMap(e => e.exported_by ?? []))].filter(user => user !== me.user_name).sort();
  const remove = () => {
    setBusy(true);
    deleteExports(queryClient, picked.map(e => e.id))
      .then(() => {
        toaster.show({ message: 'Deleting the exports: follow it above', intent: Intent.SUCCESS, icon: 'tick', timeout: 4000 });
        setSelected(new Map());
        setConfirm(false);
      })
      .catch(error => toaster.show({ message: errorMessage(error), intent: Intent.DANGER, timeout: 8000 }))
      .finally(() => setBusy(false));
  };
  const measure = item => measureExport(queryClient, ref(item))
    .then(measured => toaster.show({ message: `${formatBytes(measured.bytes)} in ${plural(measured.files, 'file')}`, timeout: 3000 }))
    .catch(error => toaster.show({ message: errorMessage(error), intent: Intent.DANGER }));

  return <>
    <Callout icon="info-sign" style={{ marginBottom: 12 }}>
      "Export" gathers runs' files in a folder to share them. By default the files are <strong>links</strong> to the runs' files:
      they take no extra space, but deleting the runs doesn't free it while the export exists. Copies take space of their own.
      Big zips are prepared by QA-Board and kept here a few days, to download. Exports to the project's bucket and to team machines
      are listed here too: deleting one deletes its folder in the bucket, but only forgets one on a team machine (its files stay there).
      Delete the exports you don't need anymore here, no need for a terminal.
    </Callout>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 10 }}>
      <span><strong>{plural(data.totals.count, 'export')}</strong>, {formatBytes(data.totals.bytes)}{data.totals.linked_bytes > 0 && <span className={Classes.TEXT_MUTED}> ({formatBytes(data.totals.linked_bytes)} linked to runs)</span>}</span>
      <span style={{ marginLeft: 'auto' }}/>
      <HTMLSelect aria-label="Sort exports" options={sort_options} value={sort} onChange={e => setSort(e.target.value)}/>
    </div>
    {exports.length === 0
      ? <NonIdealState icon="export" title="No exports" description="QA-Board tracks the exports the web app makes into folders, and the big zips it prepares for you to download. Zips your browser downloads right away aren't kept on the server. Older exports show up after an admin scans the storage."/>
      : <div style={{ overflowX: 'auto', opacity: isFetching ? 0.7 : 1 }}>
        <HTMLTable compact style={{ width: '100%' }} aria-label="Exports">
          <thead><tr><th style={{ width: 30 }}><span className={Classes.TEXT_MUTED} aria-label="Select"/></th><th>Size</th><th>Export</th><th>From</th><th>Owner</th><th>Last export</th><th><span className={Classes.TEXT_MUTED}>Actions</span></th></tr></thead>
          <tbody>
            {exports.map(item => <tr key={item.id} data-testid="export" aria-current={linked && (String(item.id) === linked || item.public_id === linked) ? 'true' : undefined}
              style={linked && (String(item.id) === linked || item.public_id === linked) ? { background: 'rgba(45, 114, 210, 0.1)' } : undefined}>
              <td>
                {item.can_delete
                  ? <Checkbox checked={selected.has(item.id)} onChange={() => toggle(item)} aria-label={`Select ${is_folder(item) ? item.path : item.filename ?? item.where ?? item.path}`} style={{ margin: 0 }}/>
                  : mine(item) && <Tooltip content="Other people have files in its folder: ask them, or an admin" hoverOpenDelay={200}><Icon icon="lock" className={Classes.TEXT_MUTED} role="img" aria-hidden={false} aria-label="Kept: other people have files in its folder"/></Tooltip>}
              </td>
              <td>
                {is_on_agent(item) ? <span className={Classes.TEXT_MUTED} style={{ fontSize: 12 }}>On {item.agent?.name}'s machine</span> : <SizeBar bytes={item.bytes ?? 0} max={max}/>}
                <div className={Classes.TEXT_MUTED} style={{ fontSize: 12 }}>{plural(item.files ?? 0, 'file')}</div>
              </td>
              <td style={{ minWidth: 220 }}>
                {item.name && <div style={{ fontWeight: 600 }}>{item.name}</div>}
                {is_folder(item) ? <Path path={item.path}/> : is_on_agent(item) ? <AgentPath item={item}/> : <code style={{ wordBreak: 'break-all' }}>{item.filename ?? item.path}</code>}
                {item.message && <div className={Classes.TEXT_MUTED} style={{ fontSize: 12 }}>{item.message}</div>}
                {item.expires_at && item.state === 'done' && <div className={Classes.TEXT_MUTED} style={{ fontSize: 12 }}>Kept until <Time iso={item.expires_at}/></div>}
                <div style={{ marginTop: 2, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  <ExportStateTag item={item}/>
                  {is_active(item) && item.progress?.files > 0 && <Tag minimal>{item.progress.done ?? 0}/{plural(item.progress.files, 'file')}</Tag>}
                  <LinkedTag item={item}/>
                  {item.exports > 1 && <Tag minimal>{item.exports} exports in this folder</Tag>}
                  {item.source === 'scan' && <Tooltip content="Found on disk by a storage scan" hoverOpenDelay={200}><Tag minimal>Found by a scan</Tag></Tooltip>}
                  {item.in_chosen_folder && <ChosenFolderTag/>}
                </div>
              </td>
              <td style={{ fontSize: 12 }}>
                {item.project_id
                  ? <>{item.project_id}{item.hexsha && <> · <Link to={`/${item.project_id}/commit/${item.hexsha}${item.batch_label ? `?batch=${encodeURIComponent(item.batch_label)}` : ''}`}><code>{item.hexsha.slice(0, 8)}</code></Link></>}{item.batch_label && <div className={Classes.TEXT_MUTED}>{item.batch_label}</div>}</>
                  : <span className={Classes.TEXT_MUTED}>—</span>}
              </td>
              <td style={{ fontSize: 12 }}>{item.owner ?? item.created_by ?? '—'}</td>
              <td><Time iso={item.updated_at}/></td>
              <td style={{ whiteSpace: 'nowrap' }}>
                <DownloadButton item={item} size="small" variant="minimal"/>
                {shared_paths && is_folder(item) && <Tooltip content="Copy the path" hoverOpenDelay={300}><Button variant="minimal" size="small" icon="duplicate" aria-label={`Copy ${item.path}`} onClick={() => copyWithToast(item.path, { what: 'the path' })}/></Tooltip>}
                {mine(item) && is_folder(item) && <Tooltip content={item.measured_at ? <>Measure it again (measured <Time iso={item.measured_at}/>)</> : 'Measure it'} hoverOpenDelay={300}>
                  <Button variant="minimal" size="small" icon="refresh" aria-label={`Measure ${item.path}`} onClick={() => measure(item)}/>
                </Tooltip>}
              </td>
            </tr>)}
          </tbody>
        </HTMLTable>
        {data.totals.count > exports.length && <p className={Classes.TEXT_MUTED}>The first {formatNumber(exports.length)} of {formatNumber(data.totals.count)}.</p>}
      </div>}

    {picked.length > 0 && <section aria-label="Selected exports" className={`${Classes.CARD} ${Classes.ELEVATION_3}`} style={{ position: 'sticky', bottom: 12, zIndex: 10, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', marginTop: 16, padding: '10px 16px' }}>
      <span><strong>{plural(picked.length, 'export')}</strong> selected · <strong>{formatBytes(picked_bytes)}</strong></span>
      <Button variant="minimal" text="Clear" onClick={() => setSelected(new Map())}/>
      <span style={{ marginLeft: 'auto' }}/>
      <Button intent={Intent.DANGER} icon="trash" text="Delete…" onClick={() => setConfirm(true)}/>
    </section>}
    <Alert
      isOpen={confirm}
      intent={Intent.DANGER}
      icon="trash"
      confirmButtonText={`Delete ${plural(picked.length, 'export')}`}
      cancelButtonText="Cancel"
      loading={busy}
      onConfirm={remove}
      onCancel={() => setConfirm(false)}
    >
      <p>Delete {plural(picked.length, 'export')} ({formatBytes(picked_bytes)})? People you shared them with lose them. The runs are not deleted.</p>
      {picked_linked > 0 && <p className={Classes.TEXT_MUTED}>{formatBytes(picked_linked)} are links to runs' files: that space is freed only once the runs are deleted too.</p>}
      {picked_others.length > 0 && <p data-testid="others-exported"><strong>Others exported into {picked.length > 1 ? 'these folders' : 'this folder'} too: {picked_others.join(', ')}.</strong> Their exports are deleted as well: check with them first.</p>}
      {picked_on_agents.length > 0 && <p data-testid="on-agents">{plural(picked_on_agents.length, 'export')} {picked_on_agents.length > 1 ? 'are' : 'is'} on agents' machines: QA-Board forgets {picked_on_agents.length > 1 ? 'them' : 'it'}, and {picked_on_agents.length > 1 ? 'their' : 'its'} files stay there. Those still being written are cancelled: their agent removes what it wrote.</p>}
      {picked_chosen.length > 0 && <p><strong>{plural(picked_chosen.length, 'export')} {picked_chosen.length > 1 ? 'are' : 'is'} in a folder someone chose:</strong> everything in {picked_chosen.length > 1 ? 'these folders' : 'it'} is deleted, not only what was exported.</p>}
    </Alert>
  </>;
};

export default ExportsView;
