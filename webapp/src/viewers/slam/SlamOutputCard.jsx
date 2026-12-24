import { useLayoutEffect, useMemo, useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { tsvParse } from "d3-dsv";

import Plot, { usePreloadPlotly } from "../../components/Plot";
import { fileQuery } from "../../api/queries";
import { plot_color } from "../../sideColors";
import { useIsDark } from "../../theme";
import { useLabels } from "../../hooks";
import { ViewerLoading } from "../ViewerStates";
import { trajectory_height } from "../loadingRoom";

// No "Upload to Cloud" button: it would send the data to Plotly's servers (also the default in components/PlotlyPlot)
const config = {
  displayModeBar: true,
  showSendToCloud: false,
};

// the new and reference traces have the names and colors of what we compare (src/sideColors.js)
const groundtruth = { name: "groundtruth", color: "#4daf4a" };


// The files are tab-separated values
const text_file_query = url => ({
  ...fileQuery(url, { responseType: 'text' }),
  // while we load other outputs, we keep showing the current ones
  placeholderData: keepPreviousData,
});

// Without url, there is nothing to load
const useTextFile = url => {
  const query = useQuery(text_file_query(url));
  return {
    data: url ? query.data : undefined,
    is_settled: !url || query.isSuccess || query.isError,
  };
};

// Returns undefined if the data is missing or can't be parsed
const try_parse = (text, parse, label) => {
  if (text === undefined) return undefined;
  try {
    return parse(text);
  } catch {
    console.log(`error at ${label}`);
    return undefined;
  }
};


const px = (value, fallback) => parseFloat(String(value ?? fallback).replace(/px$/, ''));

const SlamOutputCard = ({ output_new, output_ref, show_debug, select_debug = "", path = 'camera_poses_debug.csv', show_3d = true, layout, style, labels: labels_ }) => {
  const labels = useLabels(labels_);
  // the card's width, shared by the plots of each axis and the 3D view: at most the room there is (phones). Side by side
  // when each gets 300 px, else one above the other
  const [box, setBox] = useState(null);
  const [box_width, setBoxWidth] = useState(null);
  useLayoutEffect(() => {
    if (!box || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => setBoxWidth(Math.round(entry.contentRect.width)));
    observer.observe(box);
    return () => observer.disconnect();
  }, [box]);
  const width = Math.min(px(style?.width, 700), box_width || Infinity);
  const side_by_side = show_3d && (width - 16) / 2 >= 300;
  const plot_width = side_by_side ? Math.floor((width - 16) / 2) : width;
  const has_groundtruth = output_new.metrics.translation_aape !== null;
  const has_reference = output_ref !== undefined && output_ref !== null && output_ref.output_dir_url !== undefined;

  usePreloadPlotly();
  const file_new = useTextFile(`${output_new.output_dir_url}/${path}`);
  const file_gt = useTextFile(has_groundtruth ? `${output_new.output_dir_url}/GT_final.txt` : null);
  const file_ref = useTextFile(has_reference ? `${output_ref.output_dir_url}/${path}` : null);
  const file_debug_new = useTextFile(show_debug ? `${output_new.output_dir_url}/DebugExtensions.txt` : null);
  const file_debug_ref = useTextFile(show_debug && has_reference ? `${output_ref.output_dir_url}/DebugExtensions.txt` : null);

  const { test_input_path } = output_new;
  const poses_new = useMemo(() => try_parse(file_new.data, text => parse_poses(text, test_input_path), "get_new"), [file_new.data, test_input_path]);
  const poses_gt = useMemo(() => try_parse(file_gt.data, text => parse_poses(text, test_input_path), "get_gt"), [file_gt.data, test_input_path]);
  const poses_ref = useMemo(() => try_parse(file_ref.data, text => parse_poses(text, test_input_path), "get_ref"), [file_ref.data, test_input_path]);
  const data_debug_new = useMemo(() => try_parse(file_debug_new.data, parse_debug, "get_new_debug"), [file_debug_new.data]);
  const data_debug_ref = useMemo(() => try_parse(file_debug_ref.data, parse_debug, "get_ref_debug"), [file_debug_ref.data]);

  // the traces' names and colors: what the commit page calls the runs
  const is_dark = useIsDark();
  const style_new = useMemo(() => ({ name: labels.new, color: plot_color(labels.colors.new, is_dark) }), [labels.new, labels.colors.new, is_dark]);
  const style_ref = useMemo(() => ({ name: labels.reference, color: plot_color(labels.colors.reference, is_dark) }), [labels.reference, labels.colors.reference, is_dark]);

  // other traces are made with regards to the columns of the new data
  const data_set = poses_new?.data_set;
  const traces_6dof = useMemo(() => ({
    groundtruth: poses_gt && make_traces(poses_gt, "groundtruth", data_set, groundtruth),
    reference: poses_ref && make_traces(poses_ref, "reference", data_set, style_ref),
    new: poses_new && make_traces(poses_new, "new", data_set, style_new),
  }), [poses_gt, poses_ref, poses_new, data_set, style_new, style_ref]);
  const traces_3d = useMemo(() => ({
    groundtruth: poses_gt && make_traces3d(poses_gt, "groundtruth", groundtruth),
    reference: poses_ref && make_traces3d(poses_ref, "reference", style_ref),
    new: poses_new && make_traces3d(poses_new, "new", style_new),
  }), [poses_gt, poses_ref, poses_new, style_new, style_ref]);
  const traces_debug = useMemo(() => ({
    new: data_debug_new && make_traces_debug(data_debug_new, "new", select_debug, style_new),
    reference: data_debug_ref && make_traces_debug(data_debug_ref, "reference", select_debug, style_ref),
  }), [data_debug_new, data_debug_ref, select_debug, style_new, style_ref]);

  const is_loaded = file_new.is_settled && file_gt.is_settled && file_ref.is_settled;
  if (!is_loaded) {
    return <ViewerLoading height={trajectory_height}/>;
  }
  if (data_set === undefined){
    console.log("Error: data_set undefined at render!");
  }

  let traces = [];
  ["groundtruth", "reference", "new"].forEach(label => {
    if (traces_6dof[label])
      traces = [...traces, ...traces_6dof[label]];
  });
  if (show_debug) {
    ["reference", "new"].forEach(label => {
      if (traces_debug[label])
        traces = [...traces, ...traces_debug[label]];
    });
  }

  const data_3d = ["groundtruth", "reference", "new"]
    .map(label => traces_3d[label])
    .filter(trace => !!trace);

  // people's zoom and 3D view survive redraws (the theme, the card's width...) as long as the files are the same
  const uirevision = [output_new.output_dir_url, has_reference ? output_ref.output_dir_url : '', path].join(' ');

  return <div ref={setBox} style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
    <Plot
      data={traces}
      layout={{
        ...make_layout(show_debug, traces_debug.new, data_set),
        width: plot_width,
        uirevision,
        ...layout
      }}
      config={config}
    />
    {show_3d &&
      <Plot
        data={data_3d}
        layout={{ ...layout3d, scene: scene3d(data_3d), width: plot_width, height: Math.min(plot_width, 500), uirevision }}
        config={config}
      />
    }
  </div>
}

const parse_debug = text_string => {
  let data = tsvParse(text_string);
  var output = {};
  data.columns.forEach(c => (output[c] = []));

  let t0 = data[0]["t"];
  for (let i = 1; i < data.length; i++) {
    // we don't plot the 1st point, often far away in time...
    let row = data[i];
    row["t"] = parseFloat(row["t"] - t0);
    data.columns.forEach(c => output[c].push(parseFloat(row[c])));
  }
  return output;
};

const is_old_format = text_string => {
  let data = tsvParse(text_string);
  if (Object.keys(data[0]).includes('t'))
    return false;
  return true;
}

const parse_poses = (text_string, test_input_path) => {
  let data = {}
  let old_farmat = false;
  if (is_old_format(text_string, test_input_path)) old_farmat = true;
  if (old_farmat) {
    let headers = [
      "rX",
      "rY",
      "rZ",
      "x",
      "y",
      "z",
      "t\n"
    ].join("\t");
    data = tsvParse(headers + text_string);
  }
  else{
    data = tsvParse(text_string);
  }
  let data_set = {columns: []}; 
  let keys = data.columns;
  let idx = 0
  for (let i = 0; i < keys.length; i++ ) {
    if (keys[i] !== 't') {
      data_set.columns.push(keys[i]);
      data_set[keys[i]] = {order: idx, values: []};
      idx++;
    }
  }
  let t = [];
  keys = data_set.columns
  // we ignore the 1st point, often far away in time...
  for (let i = 1; i < data.length; i++) {
    let row = data[i];
    for (let j = 0; j < keys.length; j++ ) {
      data_set[keys[j]].values.push(parseFloat(row[keys[j]]));
    }
    if (old_farmat) {
      t.push(parseFloat(row['t'] / 1000));
    }
    else {
      t.push(parseFloat(row['t']));
    }
  }
  return {data_set, t};
};

// style: the traces' { name, color }
const make_traces = function(poses, label, data_set, style) {
  try{
    var columns = ['q_w', 'q_x', 'q_y', 'q_z', 'x', 'y', 'z']
    if (data_set !== undefined) {
      columns = data_set.columns;
    }
    else {
      console.log("Error: make_trace for ".concat(label).concat(" called with undefined data_set!"));
    }
    //create a trace only for data that also appears in the new data set
    var filtered_columns = poses.data_set.columns.filter(c => columns.includes(c))
    return filtered_columns.map((c, i) => {
      var index = columns.indexOf(c);
      return {
        x: poses.t,
        y: poses.data_set[c].values,
        line: {
          color: style.color,
          width: label === "reference" ? 3 : 2 // ref wider to highlight bit accuracy
        },
        marker: {
          color: style.color,
          size: 5
        },
        mode: "lines",
        name: style.name,
        legendgroup: label,
        yaxis: `y${(index + 1)}`,
        // once per run, whatever its columns
        showlegend: i === 0
      };
    });
  }catch{console.log("error at make traces for ".concat(label))}  
};

const make_traces3d = function(poses, label, style) {
  const sample = (x, i) => i % 5 === 0;
  const include_reducer = (accum, curr) => accum && poses.data_set.columns.includes(curr);
  
  if (['x', 'y', 'z'].reduce(include_reducer)){
    return {
      type: "scatter3d",
      x: poses.data_set['x'].values.filter(sample),
      y: poses.data_set['y'].values.filter(sample),
      z: poses.data_set['z'].values.filter(sample),
      mode: "lines",
      line: {
        width: label === "reference" ? 3 : 2,
        color: style.color,
        opacity: 0.8
      },
      name: style.name,
      legendgroup: label,
      showlegend: true
    };
  }
  else{
    console.log("could not find 3 axis for ".concat(label));
  }
  
};

const make_traces_debug = (data, label, select_string, style) => {
  if (!data) return [];
  var select = c => {
    if (select_string.length === 0) return false;
    let searched = c.toLowerCase();
    let tokens = select_string.split(" ");
    for (var i in tokens) {
      let search = tokens[i].toLowerCase();
      if (searched.includes(search)) return true;
    }
    return false;
  };
  let traces = Object.keys(data)
    .filter(select)
    .filter(c => c !== "t")
    .sort()
    .map((c, index) => {
      return {
        x: data.t,
        y: data[c],
        line: {
          color: style.color,
          width: label === "reference" ? 3 : 2 // reference wider to highlight bit accuracy
        },
        marker: {
          color: style.color,
          size: 5
        },
        mode: "lines",
        name: c,
        legendgroup: label,
        yaxis: `y${7 + index}`,
        showlegend: false
      };
    });
  return traces;
};

const make_layout = (show_debug, debug_data, data_set) => {
  var axes = ['q_w', 'q_x', 'q_y', 'q_z', 'x', 'y', 'z'];
  if (data_set !== undefined) {
    axes = data_set.columns;
  }
  else {
    console.log("Error: make_layout called with undefined data_Set!");
  }
  var n_columns = axes.length;  

  // 6dof+confidence and the debug info
  var n_yaxis =
    (show_debug && debug_data !== undefined) ? (n_columns + Object.keys(debug_data).length) : n_columns;
  const height = (show_debug ? 120 : 85) * n_yaxis + 100;
  var layout = {
    type: "scattergl", // try scatter
    height,
    width: 350,
    // autosize: false,
    // named, else Plotly forgets the zoom at each redraw, whatever the uirevision
    xaxis: { autorange: true },
    margin: { l: 60, r: 0, b: 40, t: 60, pad: 10 },
    // under the toolbar, which would take its clicks
    legend: { orientation: 'h', x: 0, y: 1 - 32 / height, yanchor: 'top', yref: 'container', traceorder: "grouped", tracegroupgap: 0 },
    annotations: [],
  };
  if (show_debug && debug_data !== undefined) {
    let debug_axes = Object.values(debug_data).map(t => t.name);
    axes = axes.concat(debug_axes);
  }
  axes.forEach((title, index) => {
    let yaxis = `yaxis${index === 0 ? "" : index + 1}`;
    // each has a fifth of its row above it, for its name: beside it, long names would run into the next axis'
    const top = (index + 0.8) / axes.length;
    layout[yaxis] = { domain: [index / axes.length, top], nticks: 4 };
    layout.annotations.push({ text: title, xref: 'paper', x: 0, xanchor: 'left', yref: 'paper', y: top, yanchor: 'bottom', showarrow: false, font: { size: 12 }, borderpad: 0 });
  });
  return layout;
};

// The same scale on x and y: a trajectory isn't stretched. z keeps some height: robots mostly drive on a floor. And what
// climbs much higher than it moves (a rocket, a drone) keeps some width, else its path is a thin line.
const MIN_HEIGHT = 0.25, MIN_WIDTH = 0.4;
// Where people look from at first, towards the center: at least that far, and as far as it takes to see the box whole. Else
// large ones are cut, like those of paths in a camera's axes (z forward), as tall as they are wide. VIEW: what Plotly's
// camera sees on each side of its axis, at a distance of 1, with room for the axes' labels.
const EYE = [-0.35, -1.15, 0.85];
const VIEW = Math.tan(Math.PI / 8) * 0.8;
const eye_of = size => {
  const length = Math.hypot(...EYE);
  const [x, y, z] = EYE.map(v => v / length);
  const across = Math.hypot(x, y);
  const right = [-y / across, x / across, 0], up = [-z * x / across, -z * y / across, across];
  // half the box, along a direction: its furthest corner
  const reach = axis => axis.reduce((sum, v, i) => sum + Math.abs(v) * size[i] / 2, 0);
  const distance = Math.max(length, Math.max(reach(right), reach(up)) / VIEW + reach([x, y, z]) / 2);
  return { x: x * distance, y: y * distance, z: z * distance };
};
export const scene3d = traces => {
  const range = axis => {
    const values = traces.flatMap(t => t[axis]).filter(Number.isFinite);
    return values.length ? Math.max(...values) - Math.min(...values) : 0;
  };
  const [x, y, z] = ['x', 'y', 'z'].map(range);
  const largest = Math.max(x, y, z) || 1;
  const wider = Math.max(1, MIN_WIDTH * largest / (Math.max(x, y) || largest));
  const size = [Math.max(wider * x / largest, 0.1), Math.max(wider * y / largest, 0.1), Math.max(z / largest, MIN_HEIGHT)];
  return {
    aspectmode: 'manual',
    aspectratio: { x: size[0], y: size[1], z: size[2] },
    camera: { eye: eye_of(size) },
  };
};

const layout3d = {
  width: 350,
  height: 350,
  margin: { l: 0, r: 0, b: 0, t: 30, pad: 0 },
  legend: { x: 0, y: 1, traceorder: "grouped", tracegroupgap: 0, orientation: 'h' },
};

export default SlamOutputCard;
