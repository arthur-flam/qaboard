// What to say of the results at a glance: a sentence or two, and the run to open first. Not a list: the page has the runs. The
// server writes it, by rules (backend/api/point_of_view.py, qaboard/point_of_view/). The page never waits for it.
//
// When runs failed, it goes in the box that lists them (FailedRunsCallout in components/messages.jsx), else in its own.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Icon } from "@blueprintjs/core";

import { pointOfViewQuery } from "../api/queries";
import { goToRun, run_element } from "../currentRun";
import { updateSelected } from "../selection";
import styles from "./PointOfView.module.css";

// The colors of the page's sections (App.css --qa-kind-*). Never a tick: it isn't a verdict
const tones = {
  look: { icon: 'eye-open', color: 'var(--qa-kind-regressed)' },
  mixed: { icon: 'comparison', color: 'var(--qa-kind-missed)' },
  fine: { icon: 'info-sign', color: 'var(--qa-kind-unmatched)' },
};

const no_outputs = {};

// What the server says of the results compared, or null: not yet, nothing to say, or not about what the page shows
export const usePointOfView = ({ new_commit, ref_commit, new_batch, selected, selected_batch_new, selected_batch_ref }) => {
  const { new_project, ref_project, filter_batch_new } = selected;
  const outputs = Object.values(new_batch?.outputs ?? no_outputs);
  // a batch compared with itself, e.g. of a project's first commit, says nothing
  const is_itself = new_commit?.id === ref_commit?.id && selected_batch_new === selected_batch_ref;
  // it's about all the runs, of one project
  const enabled = !!new_commit?.id && !!ref_commit?.id && new_project === ref_project && !is_itself && !filter_batch_new && outputs.length > 0;
  const { data } = useQuery({
    ...pointOfViewQuery({
      project: new_project, commit: new_commit?.id, batch: selected_batch_new, reference: ref_commit?.id, reference_batch: selected_batch_ref,
      progress: outputs.filter(o => o.is_pending).length,
    }),
    enabled,
  });
  return enabled && data && (data.text || data.failures) ? data : null;
};

// To the run's card, tile or row when the page has it, else to its card in Visualizations
const open_run = run => {
  goToRun(run);
  const element = run_element(run);
  if (element) element.scrollIntoView?.({ block: 'center' });
  else updateSelected({ selected_views: 'visualizations', current_run: run });
};

// Names come from runs: always text, never HTML. children: before the button of the details, under the text
const Text = ({ view, className, children }) => {
  const [open, setOpen] = useState(false);
  const toggle = view.details.length > 0 && <Button size="small" variant="minimal" icon={open ? 'chevron-up' : 'chevron-down'} aria-expanded={open} onClick={() => setOpen(!open)}>
    {open ? 'Less' : 'Details'}
  </Button>;
  return <div className={className} data-testid="point-of-view">
    <p>{[view.failures, view.text].filter(Boolean).join(' ')}{!children && <> {toggle}</>}</p>
    {children && <div className={styles.row}>{children}{toggle}</div>}
    {open && <ul className={styles.details}>{view.details.map(text => <li key={text}>{text}</li>)}</ul>}
  </div>;
};

// In the box of the runs that failed, above them
export const PointOfViewText = ({ view }) => <Text view={view} className={styles.with_failures}/>;

export const PointOfView = ({ view }) => {
  // without a failed run, there is nothing to say of failures
  if (!view.text) return null;
  const { icon, color } = tones[view.tone] ?? tones.fine;
  return <section className={styles.view} aria-label="At a glance" style={{ '--tone': color }}>
    <Icon icon={icon} size={18} className={styles.icon}/>
    <Text view={{ ...view, failures: '' }} className={styles.body}>
      {view.start && <>Start with <Button size="small" variant="outlined" title={view.start.what} onClick={() => open_run(view.start.run_id)}>{view.start.name}</Button></>}
    </Text>
  </section>;
};
