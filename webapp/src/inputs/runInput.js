// From a run to its input, on the Inputs page, where people annotate: the results' pages only show annotations. The browser's Back is the way
// back, and the page has a link to the run
import { matchRoutes, history } from "../routing/router";
import { project_routes } from "../routing/route_paths";
import { url_for_selection } from "../routing/selection";
import { is_image } from "../viewers/images/utils";
import { ref } from "../publicIds";
import { file_kind } from "./api";
import { input_link } from "./address";

const has_page = output => !!output?.test_input_public_id;
// how people annotate each kind of file. Any can be labeled
const annotating = path => is_image({ path }) ? 'draw regions and label them'
  : { audio: 'mark parts of it and label them', video: 'mark parts of it and label them', text: 'mark lines of it and label them' }[file_kind(path)] ?? 'label it';
export const annotates_input = has_page;

// The page people leave, at the run on a commit's page (?run=, src/routing/currentRun.js): it can show many
const page_of_run = output => {
  const { pathname, search } = window.location;
  const route = matchRoutes(project_routes, pathname)?.route.name;
  if (!['commit', 'latest_commit'].includes(route)) return pathname + search;
  const url = url_for_selection({ current_run: ref(output) }, window.location);
  return `${url.pathname}?${url.search}`;
};

// => { text, title, href, open }, null when the server doesn't say which input the run's is (older servers, pipelines)
export const input_page_of = (output, project) => {
  if (!has_page(output) || !project) return null;
  const path = output.test_input_path ?? '';
  const href = input_link(project, { public_id: output.test_input_public_id, path: output.test_input_path, database: output.test_input_database });
  return {
    text: 'Annotate this input',
    title: `Opens it on the Inputs page, where you can ${annotating(path)}. Back comes back here`,
    href,
    // `from_run`: the Inputs page offers the way back (InputsPage.jsx)
    open: () => history.push(href, { from_run: page_of_run(output) }),
  };
};
