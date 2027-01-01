/**
 * An automated tuning's configuration is checked by `qa optimize`, the server and the form, with the same messages:
 * tests/fixtures/tuning-config.json, that Python's tests read too.
 */
import fixture from '../../../../../tests/fixtures/tuning-config.json';
import { check, parse } from '../optimize_config';
import { read_space, space_knobs, recommended_evaluations, recommended_startup } from '../search_space';
import { catalog_from } from '../params';

const docs = 'https://docs.example.com/';
const messages = errors => errors.map(e => e.message.replace(`${docs}docs/auto-optimization`, '{docs}'));

describe('what is wrong with a configuration', () => {
  it.each(fixture.cases.map(c => [c.name, c]))('%s', (_, { config, errors }) => {
    const read = parse(config);
    expect(read.errors).toEqual([]);
    expect(messages(check(read.config, { docs_root: docs, decimals: read.decimals }))).toEqual(errors);
  });
});

describe('with what the project describes', () => {
  it.each(fixture.described.map(c => [c.name, c]))('%s', (_, { answer, config, errors, notes, knobs, evaluations, startup, focus }) => {
    const catalog = catalog_from(fixture.answers[answer]);
    const read = parse(config);
    expect(messages(check(read.config, { catalog, decimals: read.decimals }))).toEqual(errors);
    if (errors.length) return;
    const rows = read_space(read.config, { catalog, decimals: read.decimals });
    expect(rows.flatMap(row => [...row.notes, ...(row.parameters ?? []).flatMap(p => p.notes)]).map(n => n.text)).toEqual(notes);
    const moved = space_knobs(rows);
    expect([moved.length, recommended_evaluations(moved), recommended_startup(moved)]).toEqual([knobs, evaluations, startup]);
    const focused = Object.fromEntries(rows.filter(row => row.focus).map(row => [row.name, row.focus]));
    expect(focused).toEqual(focus ?? focused);
  });
});
