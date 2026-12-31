// /<project>/annotations, "Annotations" in the sidebar: the annotated regions side by side (annotationsPage/GalleryView.jsx), or with ?view=sets, the sets they're
// in, to manage them (annotationsPage/SetsView.jsx).
import { GalleryView } from "./annotationsPage/GalleryView";
import { SetsView } from "./annotationsPage/SetsView";
import { usePageTitle, join_title, project_name } from "../routing/pageTitle";
import { useSelected } from "../routing/selection";

const AnnotationSetsPage = () => {
  const { project, query } = useSelected();
  usePageTitle(join_title('Annotations', project_name(project)));
  // links from when the page was only the table: ?open=<sets>, ?archived=1
  const manages = query.view === 'sets' || (query.view === undefined && (!!query.open || query.archived === '1'));
  return manages ? <SetsView key={project} project={project} query={query}/> : <GalleryView key={project} project={project} query={query}/>;
};

export default AnnotationSetsPage;
