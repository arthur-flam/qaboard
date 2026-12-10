// Exports QA-Board makes later (backend/export_jobs.py): a zip the server writes, then downloaded from a link, or
// files it writes in the project's bucket for exports (api/export_bucket.py), that people get with their tools.
// The export dialog follows the one it just asked for; Storage usage → Exports lists them with the others.
import { queryOptions, useQuery } from "@tanstack/react-query";
import { AnchorButton, Button, Classes, Intent, ProgressBar, Tag, Tooltip } from "@blueprintjs/core";

import { http } from "../api/http";
import { Link } from "../router";
import { Time } from "../settings/format";
import { Callout } from "../components/headings";
import { human_size } from "./plan";
import { ref } from "../publicIds";
import { copyWithToast } from "../utils/clipboard";

export const is_active = item => item?.state === 'queued' || item?.state === 'running';

const plural = (n, word, words) => `${n} ${n === 1 ? word : (words ?? `${word}s`)}`;

// An export, its state and progress, asked again every 2 s until it's done or failed
export const exportQuery = id => queryOptions({
  queryKey: ['export', id],
  queryFn: async ({ signal }) => (await http.get(`/api/v1/exports/${id}`, { signal, background: true })).data,
  refetchInterval: query => is_active(query.state.data) ? 2000 : false,
});

// The project's bucket for exports, if its owners connected one: its s3:// URL, else null
export const useExportsBucket = (project, enabled = true) => useQuery({
  queryKey: ['exports-bucket', project],
  queryFn: async ({ signal }) => (await http.get('/api/v1/project/storage/destination', { params: { project }, signal, background: true })).data?.exports?.url ?? null,
  enabled: enabled && !!project,
  staleTime: 60 * 1000,
}).data ?? null;

const states = {
  queued: { label: 'Queued', icon: 'time' },
  running: { label: 'Preparing', intent: Intent.PRIMARY, icon: 'refresh' },
  done: { label: 'Ready', intent: Intent.SUCCESS, icon: 'tick' },
  failed: { label: 'Failed', intent: Intent.DANGER, icon: 'error' },
};

// Exports into folders have no state worth showing: they're done when they're listed
export const ExportStateTag = ({ item }) => {
  if (!item || item.destination === 'folder' || !item.state) return null;
  const state = states[item.state] ?? { label: item.state };
  return <Tag minimal intent={state.intent} icon={state.icon}>{state.label}</Tag>;
};

// Zips: Download. Exports in the project's bucket: copy their s3:// URL, or the command that downloads them
export const DownloadButton = ({ item, ...props }) => item?.download_url
  ? <AnchorButton icon="download" intent="primary" text="Download" href={item.download_url} download={item.filename} {...props}/>
  : item?.bucket_url
  ? <>
    <Tooltip content={<>Copy <code>{item.bucket_url}</code></>} hoverOpenDelay={300}>
      <Button icon="duplicate" aria-label={`Copy ${item.bucket_url}`} onClick={() => copyWithToast(item.bucket_url, { what: 'the URL' })} {...props}/>
    </Tooltip>
    {item.console_url && <Tooltip content="Open the folder in the AWS console" hoverOpenDelay={300}>
      <AnchorButton icon="share" aria-label="Open in the AWS console" href={item.console_url} target="_blank" rel="noopener noreferrer" {...props}/>
    </Tooltip>}
  </>
  : null;

// Exports in the project's bucket, once done: where, and how to get them
export const BucketFolder = ({ item }) => <>
  <p style={{ margin: '0 0 6px' }}><code style={{ wordBreak: 'break-all' }}>{item.bucket_url}</code></p>
  {item.sync_command && <p style={{ margin: '0 0 6px' }}>
    Get them with the AWS CLI: <code style={{ wordBreak: 'break-all' }}>{item.sync_command}</code>{' '}
    <Button variant="minimal" size="small" icon="duplicate" text="Copy" onClick={() => copyWithToast(item.sync_command, { what: 'the command' })}/>
  </p>}
  <div style={{ display: 'flex', gap: 6 }}>
    <Button size="small" icon="duplicate" text="Copy the URL" onClick={() => copyWithToast(item.bucket_url, { what: 'the URL' })}/>
    {item.console_url && <AnchorButton size="small" icon="share" text="Open in the AWS console" href={item.console_url} target="_blank" rel="noopener noreferrer"/>}
  </div>
</>;

const Progress = ({ item }) => {
  const { files, done } = item.progress ?? {};
  if (item.state === 'queued') return <p style={{ margin: '6px 0 0' }} className={Classes.TEXT_MUTED}>Waiting for its turn…</p>;
  return <div style={{ marginTop: 6 }}>
    <ProgressBar intent="primary" value={files ? (done ?? 0) / files : undefined} animate stripes/>
    {files > 0 && <div className={Classes.TEXT_MUTED} style={{ fontSize: 12, marginTop: 4 }}>{done ?? 0} of {plural(files, 'file')}</div>}
  </div>;
};

// What the dialog shows once it asked for an export: where it's at, then its Download button. `email`: where the
// link goes, if the server sends emails and knows the person's address
export const ExportLaterStatus = ({ asked, email }) => {
  const id = ref(asked);
  const { data } = useQuery({ ...exportQuery(id), initialData: asked });
  const item = data ?? asked;
  const in_bucket = item.destination === 'bucket';
  const where = email
    ? <>We'll email you {in_bucket ? '' : 'a link '}at <strong>{email}</strong> when it's ready. It'll also be in <Link to={`/storage/exports?export=${id}`}>Storage usage → Exports</Link>.</>
    : <>It'll be in <Link to={`/storage/exports?export=${id}`}>Storage usage → Exports</Link>{in_bucket ? '' : ', with its Download button'}. You can close this dialog.</>;
  if (item.state === 'failed')
    return <Callout intent="danger" icon="error" title="The export failed">{item.message ?? 'Try again, or tell your QA-Board admins.'}</Callout>;
  if (item.state === 'done' && in_bucket)
    return <Callout intent={item.message ? 'warning' : 'success'} icon={item.message ? 'warning-sign' : 'tick'}
      title={`In the project's bucket: ${plural(item.files ?? item.progress?.files ?? 0, 'file')}${item.bytes ? ` (${human_size(item.bytes)})` : ''}`}>
      {item.message && <p style={{ margin: '0 0 6px' }}>{item.message}</p>}
      <BucketFolder item={item}/>
    </Callout>;
  if (item.state === 'done')
    return <Callout intent={item.message ? 'warning' : 'success'} icon={item.message ? 'warning-sign' : 'tick'}
      title={`Ready: ${plural(item.files ?? item.progress?.files ?? 0, 'file')} in ${item.filename}${item.bytes ? ` (${human_size(item.bytes)})` : ''}`}>
      {item.message && <p style={{ margin: '0 0 6px' }}>{item.message}</p>}
      <DownloadButton item={item}/>
      {item.expires_at && <p style={{ margin: '6px 0 0' }} className={Classes.TEXT_MUTED}>QA-Board keeps it until <Time iso={item.expires_at}/>.</p>}
    </Callout>;
  return <Callout intent="primary" icon="time" title={in_bucket ? "Exporting to the project's bucket" : `Preparing ${item.filename ?? 'the export'}`}>
    <p style={{ margin: 0 }}>{where}</p>
    <Progress item={item}/>
  </Callout>;
};
