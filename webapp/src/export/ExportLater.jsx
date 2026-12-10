// Exports QA-Board makes later (backend/export_jobs.py): a zip the server writes, then downloaded from a link.
// The export dialog follows the one it just asked for; Storage usage → Exports lists them with the others.
import { queryOptions, useQuery } from "@tanstack/react-query";
import { AnchorButton, Classes, Intent, ProgressBar, Tag } from "@blueprintjs/core";

import { http } from "../api/http";
import { Link } from "../router";
import { Time } from "../settings/format";
import { Callout } from "../components/headings";
import { human_size } from "./plan";
import { ref } from "../publicIds";

export const is_active = item => item?.state === 'queued' || item?.state === 'running';

const plural = (n, word, words) => `${n} ${n === 1 ? word : (words ?? `${word}s`)}`;

// An export, its state and progress, asked again every 2 s until it's done or failed
export const exportQuery = id => queryOptions({
  queryKey: ['export', id],
  queryFn: async ({ signal }) => (await http.get(`/api/v1/exports/${id}`, { signal, background: true })).data,
  refetchInterval: query => is_active(query.state.data) ? 2000 : false,
});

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

export const DownloadButton = ({ item, ...props }) => item?.download_url
  ? <AnchorButton icon="download" intent="primary" text="Download" href={item.download_url} download={item.filename} {...props}/>
  : null;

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
  const where = email
    ? <>We'll email you a link at <strong>{email}</strong> when it's ready. It'll also be in <Link to={`/storage/exports?export=${id}`}>Storage usage → Exports</Link>.</>
    : <>It'll be in <Link to={`/storage/exports?export=${id}`}>Storage usage → Exports</Link>, with its Download button. You can close this dialog.</>;
  if (item.state === 'failed')
    return <Callout intent="danger" icon="error" title="The export failed">{item.message ?? 'Try again, or tell your QA-Board admins.'}</Callout>;
  if (item.state === 'done')
    return <Callout intent={item.message ? 'warning' : 'success'} icon={item.message ? 'warning-sign' : 'tick'}
      title={`Ready: ${plural(item.files ?? item.progress?.files ?? 0, 'file')} in ${item.filename}${item.bytes ? ` (${human_size(item.bytes)})` : ''}`}>
      {item.message && <p style={{ margin: '0 0 6px' }}>{item.message}</p>}
      <DownloadButton item={item}/>
      {item.expires_at && <p style={{ margin: '6px 0 0' }} className={Classes.TEXT_MUTED}>QA-Board keeps it until <Time iso={item.expires_at}/>.</p>}
    </Callout>;
  return <Callout intent="primary" icon="time" title={`Preparing ${item.filename ?? 'the export'}`}>
    <p style={{ margin: 0 }}>{where}</p>
    <Progress item={item}/>
  </Callout>;
};
