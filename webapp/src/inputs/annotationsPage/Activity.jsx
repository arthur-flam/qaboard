// How many annotations were made each week: bars, each a filter. The one looked at keeps its color, the others fade
import { DateTime } from "luxon";
import { Classes } from "@blueprintjs/core";

import { plural_number } from "../../utils/plural";
import { full_date, relative } from "../dates";
import styles from "./page.module.css";

export const week_words = monday => {
  const from = DateTime.fromISO(monday), to = from.plus({ days: 6 });
  return `${from.toFormat('MMM d')} – ${to.toFormat(from.month === to.month ? 'd' : 'MMM d')}`;
};

// `weeks`: [{week: its monday, count}], the last one is this week
export const Activity = ({ weeks, last_at, chosen, onChoose }) => {
  const most = Math.max(0, ...weeks.map(({ count }) => count));
  // a bar or two show nothing that a date doesn't say
  if (weeks.filter(({ count }) => count > 0).length < 3 && !chosen) return last_at
    ? <p className={`${styles.last} ${Classes.TEXT_MUTED}`} title={full_date(last_at)}>last one {relative(last_at)}</p>
    : null;
  if (most === 0) return null;
  const last = weeks.findLast(({ count }) => count > 0).week;
  const ago = weeks.length - 1 - weeks.findIndex(({ week }) => week === last);
  return <figure className={styles.activity}>
    <figcaption className={Classes.TEXT_MUTED}>
      Made each week <span>{chosen ? week_words(chosen) : ago === 0 ? 'the last ones this week' : ago === 1 ? 'the last ones last week' : `none for ${ago - 1} weeks`}</span>
    </figcaption>
    <div className={styles.weeks} role="group" aria-label="Annotations made each week">
      {weeks.map(({ week: monday, count }) => <button
        key={monday} type="button" className={styles.week} disabled={count === 0} aria-pressed={chosen === monday} data-faded={!!chosen && chosen !== monday || undefined}
        title={`${week_words(monday)}: ${count === 0 ? 'none' : plural_number(count, 'annotation')}`} aria-label={`${week_words(monday)}: ${plural_number(count, 'annotation')}`} onClick={() => onChoose(chosen === monday ? '' : monday)}
      ><span style={{ height: count === 0 ? 1 : `max(3px, ${100 * count / most}%)` }}/></button>)}
    </div>
  </figure>;
};
