// The sets of annotations (with how many inputs have annotations in each), their labels, and with or without any
import { Link } from "../../routing/router";
import { ref } from "../../publicIds";
import { annotations_path } from "../annotationsPage/browse";
import { Choice, Choices, Facet, FacetTitle, most_of } from "../facets";

const max_labels = 30;

export const AnnotationFacets = ({ project, filters, setFilters, sets, labels, set_name }) => {
  const active = !!(filters.annotation_set || filters.label || filters.has_annotations || filters.without_annotations);
  if (!active && sets.length === 0 && labels.length === 0) return null;
  // sets by their public id (their integer id in older links)
  const key = s => String(ref(s));
  const is_filtered = s => filters.annotation_set === key(s) || filters.annotation_set === String(s.id);
  const set_listed = sets.some(is_filtered);
  const label_listed = labels.some(l => l.label === filters.label);
  const most = most_of(sets), most_labels = most_of(labels);
  return <Facet title="Annotations" aside={<Link to={annotations_path(project, { set: filters.annotation_set, label: filters.label })} title="The regions themselves, side by side">See them</Link>}>
    <Choices>
      <Choice
        icon="draw" name="With annotations" pressed={filters.has_annotations} title="Inputs with annotations in the sets shown"
        onClick={() => setFilters({ has_annotations: filters.has_annotations ? '' : '1', without_annotations: '' })}
      />
      <Choice
        icon="circle" name="Without annotations" pressed={filters.without_annotations}
        title={`Inputs without annotations${filters.label ? ` labelled ${filters.label}` : ''}${filters.annotation_set ? ' in this set' : ''}: what's left to annotate`}
        onClick={() => setFilters({ without_annotations: filters.without_annotations ? '' : '1', has_annotations: '' })}
      />
      {sets.map(s => <Choice
        key={key(s)} icon="folder-close" name={s.name} title={`Inputs with annotations in the set ${s.name}`} count={s.count} share={s.count / most}
        pressed={is_filtered(s)} onClick={() => setFilters({ annotation_set: is_filtered(s) ? '' : key(s) })}
      />)}
      {filters.annotation_set && !set_listed && <Choice icon="folder-close" name={set_name} pressed onClick={() => setFilters({ annotation_set: '' })}/>}
    </Choices>
    {(labels.length > 0 || filters.label) && <>
      <FacetTitle title="Labels" level={3}/>
      <Choices aria-label="Labels">
        {labels.slice(0, max_labels).map(l => <Choice
          key={l.label} name={l.label} title={`Inputs with an annotation labelled ${l.label}`} count={l.count} share={l.count / most_labels}
          pressed={filters.label === l.label} onClick={() => setFilters({ label: filters.label === l.label ? '' : l.label })}
        />)}
        {filters.label && !label_listed && <Choice name={filters.label} pressed onClick={() => setFilters({ label: '' })}/>}
      </Choices>
    </>}
  </Facet>;
};
