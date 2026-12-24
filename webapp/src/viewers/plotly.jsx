import { useCallback, useId, useMemo, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Colors } from "@blueprintjs/core";

import { usePrefsStore } from "../stores/prefs";
import { fileQuery } from "../api/queries";
import { useOptionFile } from "./namedFiles";
import { NamedFileNote } from "./NamedFileNote";
import PlotComparison from "./plotly/PlotComparison";
import { ViewerError } from "./ViewerStates";
import { OUTPUT_FRAME_SANDBOX } from "./htmlDocument";
import { plot_color } from "../sideColors";
import { useIsDark } from "../theme";
import { useLabels, useSiteConfig } from "../hooks";


// The Plotly figures of a run, compared with those of its references: plotly/ decides how, and draws them. This loads
// the files, and finds how wide the figures can be. Files are cached: switching between views doesn't fetch them again


const px = (value, fallback) => parseFloat(String(value ?? fallback).replace(/px$/, ''));

// Figures are drawn at a fixed width (Plotly's layout.width), and the card grows to fit them (OutputCard's minWidth):
// on phones, the width configured (outputs.style.width) or saved in the figure would be wider than the page. They
// are no wider than the room the card has, measured by an empty line above them (it adds nothing to the card's
// width), or, until it's measured, than the window.
const window_room = () => Math.max(280, (window.innerWidth || 840) - 48);
const useRoom = () => {
  const [room, setRoom] = useState(0);
  // a callback ref: the line is a new element when the figures replace the loading state
  const ref = useCallback(element => {
    if (!element) return undefined;
    const measure = () => setRoom(element.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, room > 0 ? room : window_room()];
};


const no_others = [];
// TanStack Query keeps the same array while the files are the same
const files_of = queries => queries.map(({ data, isPending, isFetching }) => ({ data, is_loading: isPending && isFetching }));

// others: the references shown together with the one compared (see OutputCard), with their run and its files.
// name, project, config: of the visualization, to remember how people want to see it. config_path: its path in
// qaboard.yaml when it isn't the file's, e.g. for logged media.
const PlotlyViewer = ({ output_new, output_ref, others = no_others, path, path_ref = path, path_groundtruth, path_parts, manifests, style, side_by_side, layout, labels: labels_, project, config, name, config_path }) => {
  const labels = useLabels(labels_);
  const is_dark = useIsDark();
  const together = usePrefsStore(state => state.plotsZoomTogether !== false);
  const card_id = useId();
  // by default 840px; the configuration's or the figure's width otherwise, but never wider than the card's room
  const [room_ref, room] = useRoom();
  const fit = width => typeof width === 'number' ? Math.min(width, room) : width;
  const ruler = <div ref={room_ref} aria-hidden style={{ height: 0 }}/>;
  const width = style?.width || `${Math.min(840, room)}px`;
  const height = style?.height || '525';

  // plotly can be saved as embeddable stand-alone html. If the server isolates the runs' HTML (sandbox_html), its
  // scripts run sandboxed, in an origin of their own
  const { sandbox_html } = useSiteConfig();
  const sandbox = sandbox_html ? OUTPUT_FRAME_SANDBOX : undefined;
  const is_html = !!path && path.endsWith('.html');
  const can_fetch = !!output_new?.output_dir_url && !!path && !is_html;
  const has_ref = !!output_ref;
  const url = (output, file) => can_fetch && output?.output_dir_url && file ? `${output.output_dir_url}/${file}` : undefined;
  const query_new = useQuery(fileQuery(url(output_new, path), { is_running: output_new?.is_running }));
  // we don't really care about errors for the reference: a note says it isn't there
  const query_ref = useQuery(fileQuery(url(output_ref, path_ref), { is_running: output_ref?.is_running }));
  const file_groundtruth = useOptionFile(path_groundtruth, { project, output: output_new, path, parts: path_parts, manifest: manifests?.new });
  const url_groundtruth = can_fetch ? file_groundtruth.url : undefined;
  const query_groundtruth = useQuery(fileQuery(url_groundtruth, { is_running: output_new?.is_running }));
  // the runs that aren't there, or don't have the file, aren't compared: a note says so
  const has_file = other => !!other.output?.output_dir_url && !!other.manifest?.[path];
  const files_others = useQueries({
    combine: files_of,
    queries: others.map(other => fileQuery(has_file(other) ? url(other.output, path) : undefined, { is_running: other.output?.is_running })),
  });
  const url_new = url(output_new, path);
  const url_ref = url(output_ref, path_ref);
  const figure_new = query_new.data, figure_ref = query_ref.data, figure_groundtruth = query_groundtruth.data;
  const sides = useMemo(() => [
    { id: 'new', label: labels.new, color: plot_color(labels.colors.new, is_dark), figure: figure_new, url: url_new },
    ...(figure_ref ? [{ id: 'reference', label: labels.reference, color: plot_color(labels.colors.reference, is_dark), figure: figure_ref, url: url_ref }] : []),
    ...others.flatMap((other, i) => files_others[i]?.data
      ? [{ id: `reference ${other.id ?? other.key}`, label: other.label, color: plot_color(other.color, is_dark), figure: files_others[i].data, url: `${other.output.output_dir_url}/${path}` }]
      : []),
    ...(figure_groundtruth ? [{ id: 'groundtruth', label: 'Ground truth', color: Colors.GREEN2, figure: figure_groundtruth, url: url_groundtruth }] : []),
  ], [labels, is_dark, figure_new, figure_ref, figure_groundtruth, others, files_others, url_new, url_ref, path, url_groundtruth]);

  if (is_html) {
    // as wide as the configured width, narrower to fit side by side in the card: a fixed width would make the run's
    // card grow to fit both figures at full width (OutputCard's minWidth), wider than the page
    const frame_style = { border: "none", flex: "1 1 0", minWidth: 0, width: "100%", maxWidth: width };
    return <div style={{display: "flex"}}>
        <iframe title={labels.new} scrolling="no" style={frame_style} sandbox={sandbox} src={`${output_new.output_dir_url}/${path}`} height={height}></iframe>
        {has_ref &&
        <iframe title={labels.reference} scrolling="no" style={frame_style} sandbox={sandbox} src={`${output_ref.output_dir_url}/${path_ref}`} height={height}></iframe>
        }
    </div>
  }

  // we wait for all the files
  const is_loading = [query_new, query_ref, query_groundtruth].some(q => q.isPending && q.isFetching)
    || files_others.some(file => file.is_loading) || others.some(other => other.loading);
  if (!can_fetch || is_loading || query_new.isPending) return ruler;
  if (query_new.isError) return <ViewerError path={path} error={query_new.error}/>

  return <>
    {ruler}
    <NamedFileNote what="ground truth" file={file_groundtruth} error={query_groundtruth.error}/>
    <PlotComparison
      sides={sides}
      missing={[...(has_ref && !figure_ref ? [labels.reference] : []), ...others.filter((other, i) => !files_others[i]?.data).map(other => other.label)]}
      width={fit(px(width, '840px'))}
      room={style?.width ? undefined : room}
      fit={fit}
      layout={layout}
      side_by_side={side_by_side}
      project={project}
      // the choice is for all the runs, and all the files of a visualization (e.g. one per frame)
      plot={name ?? path}
      name={name}
      path={config_path ?? path}
      config={config}
      group={together ? `plotly:${path}` : `plotly-card:${card_id}:${url_new}:${url_ref}`}
      together={together}
      is_dark={is_dark}
    />
  </>;
}

export default PlotlyViewer;
