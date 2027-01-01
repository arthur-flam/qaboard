// What to filter by, the same on the pages of inputs, of a collection and of annotations: a title, then choices, each with how many it has
import { Button, Classes, Icon } from "@blueprintjs/core";

import styles from "./facets.module.css";

export const Swatch = ({ color, className }) => <span className={[styles.swatch, className].filter(Boolean).join(' ')} style={{ background: color }}/>;

export const FacetTitle = ({ title, level = 2, children }) => {
  const Heading = `h${level}`;
  return <div className={styles.title}><Heading>{title}</Heading>{children}</div>;
};
export const Facet = ({ title, aside, children }) => <section className={styles.facet} aria-label={title}>
  <FacetTitle title={title}>{aside}</FacetTitle>
  {children}
</section>;
export const Choices = ({ className, ...props }) => <ul className={[styles.list, className].filter(Boolean).join(' ')} {...props}/>;

// A line about them. In a list, `as="li"`
export const Note = ({ as: As = 'p', children, ...props }) => <As className={styles.note} {...props}>{children}</As>;
// They couldn't be counted: the page's list shows all the same
export const NotCounted = ({ what, refetch, busy }) => <Note role="alert">Could not count {what}. <Button size="small" variant="minimal" icon="refresh" text="Retry" loading={busy} onClick={refetch}/></Note>;

// `share`: of the most in its list, 0 to 1. `within`: what comes before its name, said above it
export const Choice = ({ name, within, detail, count, share = 0, icon, swatch, pressed, disabled, onClick, title, indent }) => <li>
  <button type="button" className={styles.choice} aria-pressed={!!pressed} title={title} disabled={disabled} onClick={onClick} style={{ '--share': `${100 * share}%`, paddingLeft: indent ? 22 : undefined }}>
    {swatch && <Swatch color={swatch}/>}
    {icon && <Icon icon={icon} size={12} className={Classes.TEXT_MUTED}/>}
    <span className={styles.name}>{within && <span className="qa-sr-only">{within}</span>}{name}{detail && <span className={Classes.TEXT_MUTED}> {detail}</span>}</span>
    {' '}
    {count !== undefined && <span className={`${styles.count} ${Classes.TEXT_MUTED}`}>{count.toLocaleString('en')}</span>}
  </button>
</li>;
export const most_of = rows => Math.max(1, ...rows.map(row => row.count ?? 0));
