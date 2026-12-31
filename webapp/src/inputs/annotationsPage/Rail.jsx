// What there is to filter by, on the left: sets, labels, types, people, each with how many annotations it has now. Each list ignores its own filter
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Classes, Icon, InputGroup } from "@blueprintjs/core";

import { useUrlText } from "../../hooks/useUrlText";
import { Link } from "../../routing/router";
import { plural_number } from "../../utils/plural";
import { set_color } from "../../viewers/images/regionProviders";
import { group_owner, sharing_summary } from "../annotations";
import { kinds, manage_sets_path, names_set, ref_of, summaryQuery } from "./browse";
import styles from "./page.module.css";

// `share`: of the most in its list, 0 to 1. `within`: what comes before its name, said above it
const Choice = ({ name, within, detail, count, share, icon, swatch, pressed, onClick, title, indent }) => <li>
  <button type="button" className={styles.choice} aria-pressed={pressed} title={title} onClick={onClick} style={{ '--share': `${100 * share}%`, paddingLeft: indent ? 22 : undefined }}>
    {swatch && <span className={styles.swatch} style={{ background: swatch }}/>}
    {icon && <Icon icon={icon} size={12} className={Classes.TEXT_MUTED}/>}
    <span className={styles.choice_name}>{within && <span className="qa-sr-only">{within}</span>}{name}{detail && <span className={Classes.TEXT_MUTED}> {detail}</span>}</span>
    {' '}
    <span className={styles.choice_count}>{count.toLocaleString('en')}</span>
  </button>
</li>;

const Facet = ({ title, aside, children }) => <section className={styles.facet} aria-label={title}>
  <div className={styles.facet_title}><h2>{title}</h2>{aside}</div>
  {children}
</section>;

const most_of = rows => Math.max(1, ...rows.map(row => row.count));

// "noise/flat", "noise/texture" => under "noise/", once several sets share it
export const by_namespace = sets => {
  const namespace = set => set.name.includes('/') ? set.name.slice(0, set.name.lastIndexOf('/') + 1) : '';
  const groups = new Map();
  for (const set of [...sets].sort((a, b) => a.name.localeCompare(b.name))) groups.set(namespace(set), [...(groups.get(namespace(set)) ?? []), set]);
  return [...groups].map(([name, members]) => name && members.length > 1 ? { name, sets: members } : { name: '', sets: members });
};

const Sets = ({ project, sets, filters, toggle }) => {
  const most = most_of(sets);
  const chosen = set => filters.sets.find(value => names_set(value, set));
  return <Facet title="Sets" aside={<Link to={manage_sets_path(project)} title="Whose each is, who sees it, rename it, archive it">Manage</Link>}>
    {sets.length === 0 && <p className={Classes.TEXT_MUTED}>None has what matches.</p>}
    <ul>
      {by_namespace(sets).map(({ name, sets: members }) => <li key={name || members[0].id}>
        {name && <span className={`${styles.namespace} ${Classes.TEXT_MUTED}`}>{name}</span>}
        <ul>{members.map(set => <Choice
          key={set.id} within={name} name={name ? set.name.slice(name.length) : set.name} indent={!!name} swatch={set_color(set)} detail={set.mine ? null : `· ${group_owner(set)}`} count={set.count} share={set.count / most}
          title={[set.name, set.description, sharing_summary(set)].filter(Boolean).join('\n')} pressed={!!chosen(set)} onClick={() => toggle('set', chosen(set) ?? ref_of(set))}
        />)}</ul>
      </li>)}
    </ul>
  </Facet>;
};

const labels_shown = 12;
// a server lists that many at once
const labels_listed = 200;

// `declared`: those that the sets filtered by want, in their order: also when nobody gave them yet
const Labels = ({ project, summary, filters, toggle, setUnlabeled, declared = [] }) => {
  const [rare, setRare] = useState(false);
  const [all, setAll] = useState(false);
  const [asked, setAsked] = useState('');
  const [search, setSearch] = useUrlText(asked, setAsked);
  const { labels_total = 0, unlabeled = 0 } = summary;
  // those on the page are all of them: searched and sorted here. Else by the server
  const is_here = labels_total <= labels_listed;
  const { data: found } = useQuery({ ...summaryQuery(project, filters, { labels_q: asked, rare }), enabled: !is_here && (!!asked || rare) });
  const words = search.trim().toLowerCase();
  const listed = !is_here && (asked || rare) ? found?.labels ?? [] : summary.labels.filter(({ label }) => label.toLowerCase().includes(words));
  const unused = is_here && !words ? declared.filter(label => !listed.some(row => row.label === label)).map(label => ({ label, count: 0 })) : [];
  const used = is_here && rare ? [...listed].sort((a, b) => a.count - b.count || a.label.localeCompare(b.label)) : listed;
  const sorted = rare ? [...unused, ...used] : [...used, ...unused];
  // what's filtered by shows, also when nothing has it
  const missing = filters.labels.filter(label => !sorted.some(row => row.label === label)).map(label => ({ label, count: summary.labels.find(row => row.label === label)?.count ?? 0 }));
  const shown = [...missing, ...(all || words ? sorted : sorted.slice(0, labels_shown))];
  const most = most_of(summary.labels);
  if (labels_total === 0 && unlabeled === 0 && missing.length === 0 && unused.length === 0) return null;
  return <Facet title="Labels" aside={labels_total > 5 && <button type="button" className={styles.link} aria-pressed={rare} onClick={() => setRare(!rare)} title={rare ? 'Now: the least used first' : 'Now: the most used first'}>{rare ? 'Rarest first' : 'Most used first'}</button>}>
    {labels_total > labels_shown && <InputGroup type="search" size="small" leftIcon="search" placeholder={`Search ${plural_number(labels_total, 'label')}`} aria-label="Search labels" value={search} onChange={setSearch}/>}
    <ul>
      {shown.map(({ label, count, inputs }) => <Choice
        key={label} name={label} count={count} share={count / most} pressed={filters.labels.includes(label)} title={inputs ? `${label}: ${plural_number(count, 'annotation')} on ${plural_number(inputs, 'input')}` : label} onClick={() => toggle('label', label)}
      />)}
      {!words && (unlabeled > 0 || filters.unlabeled) && <Choice name={<i>No label</i>} count={unlabeled} share={unlabeled / most} pressed={filters.unlabeled} onClick={setUnlabeled}/>}
    </ul>
    {words && sorted.length === 0 && <p className={Classes.TEXT_MUTED}>No label has “{search.trim()}”.</p>}
    {!words && sorted.length > labels_shown && <Button size="small" variant="minimal" text={all ? 'Show fewer' : `Show ${sorted.length > labels_listed - 1 ? `the first ${labels_listed}` : `all ${sorted.length}`}`} onClick={() => setAll(!all)}/>}
  </Facet>;
};

const Types = ({ summary, filters, toggle }) => {
  const rows = [...summary.types, ...filters.types.filter(type => !summary.types.some(row => row.type === type)).map(type => ({ type, count: 0 }))].filter(row => Object.hasOwn(kinds, row.type));
  const most = most_of(rows);
  // one kind only: nothing to choose
  if (rows.length < 2 && filters.types.length === 0) return null;
  return <Facet title="What's marked"><ul>
    {rows.map(({ type, count }) => <Choice key={type} name={kinds[type].name} icon={kinds[type].icon} count={count} share={count / most} pressed={filters.types.includes(type)} onClick={() => toggle('type', type)}/>)}
  </ul></Facet>;
};

const People = ({ summary, filters, toggle, setDisagree }) => {
  const people = summary.people.map(({ user, count }) => ({ ref: user ? ref_of(user) : 'none', name: user ? user.full_name || user.user_name : 'People who left', id: user?.id, user_name: user?.user_name, count }));
  const most = most_of(people);
  const { count: disagreeing = 0, inputs: disagreed = 0 } = summary.disagreements ?? {};
  if (people.length < 2 && filters.by.length === 0 && !disagreeing && !filters.disagree) return null;
  const chosen = person => filters.by.find(value => value === person.ref || value === String(person.id) || value === person.user_name);
  return <Facet title="People"><ul>
    {people.map(person => <Choice key={person.ref} name={person.name} icon="person" count={person.count} share={person.count / most} pressed={!!chosen(person)} onClick={() => toggle('by', chosen(person) ?? person.ref)}/>)}
    {(disagreeing > 0 || filters.disagree) && <Choice
      name="People disagree" icon="not-equal-to" count={disagreeing} share={disagreeing / most} pressed={filters.disagree} onClick={setDisagree}
      title={`What people of one set said of ${plural_number(disagreed, 'input')}, and don't agree on: good and bad, or a label and “nothing to mark”`}
    />}
  </ul></Facet>;
};

export const Rail = ({ project, summary, filters, toggle, setUnlabeled, setDisagree, declared, open }) => <aside className={styles.rail} aria-label="Filters" data-open={open || undefined}>
  {!summary ? Array.from({ length: 8 }, (_, i) => <div key={i} className={Classes.SKELETON} style={{ height: 24, marginBottom: 6 }}/>) : <>
    <Sets project={project} sets={summary.sets} filters={filters} toggle={toggle}/>
    <Labels project={project} summary={summary} filters={filters} toggle={toggle} setUnlabeled={setUnlabeled} declared={declared}/>
    <Types summary={summary} filters={filters} toggle={toggle}/>
    <People summary={summary} filters={filters} toggle={toggle} setDisagree={setDisagree}/>
  </>}
</aside>;
