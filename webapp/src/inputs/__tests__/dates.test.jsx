/**
 * Tests for the Inputs page's date filters: ranges of days in the URL, the timeline, the shortcuts, the calendar.
 * Run with: cd webapp && npm test -- inputs/__tests__/dates
 */
import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DateTime } from 'luxon';

import { clean_days, date_shortcuts, default_kind, describe_days, max_bars, parse_days, timeline } from '../dates';
import { Dates } from '../Dates';
import { describe_filters, facetsQuery, filters_key, inputs_filters_from_query, inputs_params } from '../api';

describe('ranges of days', () => {
  test('are read from the URL, open-ended or a day, in order', () => {
    expect(parse_days('2025-03-01..2025-03-31')).toEqual({ from: '2025-03-01', to: '2025-03-31' });
    expect(parse_days('2025-03-01..')).toEqual({ from: '2025-03-01', to: null });
    expect(parse_days('..2025-03-31')).toEqual({ from: null, to: '2025-03-31' });
    expect(clean_days('2025-03-01..2025-03-01')).toBe('2025-03-01');
    expect(clean_days('2025-03-31..2025-03-01')).toBe('2025-03-01..2025-03-31');
    // anything else is no filter, not an error of the server
    for (const wrong of ['', '..', 'yesterday', '2025-02-30', '2025-03-01..x', '2025-01-01..2025-01-02..2025-01-03', undefined, 2025])
      expect(clean_days(wrong)).toBe('');
  });

  test('in words', () => {
    expect(['2025-03-01..2025-03-31', '2025-01-01..2025-12-31', '2025-03-02..2025-03-08', '2025-03-02..2025-04-08', '2024-12-02..2025-04-08', '2025-03-01..', '..2025-03-01', '2025-03-01', ''].map(describe_days))
      .toEqual(['March 2025', '2025', 'Mar 2 – 8, 2025', 'Mar 2 – Apr 8, 2025', 'Dec 2, 2024 – Apr 8, 2025', 'since Mar 1, 2025', 'until Mar 1, 2025', 'Mar 1, 2025', '']);
  });

  test('go to the API, and say which inputs are selected', () => {
    const filters = inputs_filters_from_query({ recorded: '2025-03-01..2025-03-31', live: '0' });
    expect(inputs_params('p', filters)).toMatchObject({ recorded: '2025-03-01..2025-03-31', modified: undefined, tz: undefined });
    expect(describe_filters(filters)).toEqual(['recorded March 2025']);
    expect(filters_key(filters)).not.toBe(filters_key({ ...filters, recorded: '' }));
    expect(facetsQuery('p', filters).queryKey[3]).toMatchObject({ recorded: '2025-03-01..2025-03-31', facets: 'metadata' });
    // a day of modification times starts at the viewer's midnight
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: 'Asia/Jerusalem' });
    expect(inputs_params('p', { modified: '2025-03-01' })).toMatchObject({ modified: '2025-03-01', tz: 'Asia/Jerusalem' });
    vi.restoreAllMocks();
  });
});

describe('the timeline', () => {
  test('has days, weeks, months, quarters or years, empty ones too, and loses no input', () => {
    const units = [['2025-03-05', 'day'], ['2025-07-01', 'week'], ['2027-01-01', 'month'], ['2032-01-01', 'quarter'], ['2045-01-01', 'year']];
    for (const [last, unit] of units) {
      const { unit: got, bars } = timeline([['2025-03-01', 3], [last, 2]]);
      expect(got).toBe(unit);
      expect(bars.length).toBeLessThanOrEqual(max_bars);
      expect(bars.reduce((n, bar) => n + bar.count, 0)).toBe(5);
      expect([bars[0].count, bars.at(-1).count]).toEqual([3, 2]);
    }
    expect(timeline([['2025-03-01', 3], ['2025-03-03', 1]]).bars.map(b => b.count)).toEqual([3, 0, 1]);
    expect(timeline([]).bars).toEqual([]);
  });
});

test('the shortcuts: "about a year ago" is a month on each side', () => {
  const shortcuts = Object.fromEntries(date_shortcuts(DateTime.fromISO('2026-12-22T10:00')).map(({ label, from, to }) => [label, `${from}..${to}`]));
  expect(shortcuts).toMatchObject({ 'Past week': '2026-12-15..2026-12-22', 'About a year ago': '2025-11-22..2026-01-22', 2025: '2025-01-01..2025-12-31' });
});

test('the date shown first: the one filtered, else the recording date if most inputs have it', () => {
  const dates = (recorded, modified) => ({ recorded: { count: recorded }, modified: { count: modified } });
  expect(default_kind({}, dates(80, 100))).toBe('recorded');
  expect(default_kind({}, dates(3, 100))).toBe('modified');
  expect(default_kind({ recorded: '2025-03-01' }, dates(3, 100))).toBe('recorded');
});

describe('the Date section', () => {
  const dates = {
    recorded: { count: 5, unknown: 2, days: [['2025-03-01', 3], ['2025-03-03', 2]] },
    modified: { count: 7, unknown: 0, days: [['2025-06-10', 7]] },
  };
  const Page = ({ onFilters, initial = {}, answer = dates }) => {
    const [filters, setFilters] = useState({ recorded: '', modified: '', ...initial });
    return <Dates dates={answer} filters={filters} setFilters={changes => { onFilters?.(changes); setFilters({ ...filters, ...changes }); }}/>;
  };

  test('a bar keeps its days, again clears; the other date has its own filter', () => {
    const onFilters = vi.fn();
    render(<Page onFilters={onFilters}/>);
    const section = screen.getByRole('region', { name: 'Date' });
    expect(within(section).getByText('2 inputs with no recorded date')).toBeInTheDocument();
    const bar = within(section).getByRole('button', { name: 'Mar 1, 2025: 3 inputs' });
    expect(within(section).getByRole('button', { name: 'Mar 2, 2025: 0 inputs' })).toBeDisabled();
    fireEvent.click(bar);
    expect(onFilters).toHaveBeenLastCalledWith({ recorded: '2025-03-01' });
    expect(bar).toHaveAttribute('aria-pressed', 'true');
    expect(within(section).getByText('2 inputs with no recorded date: left out')).toBeInTheDocument();
    fireEvent.click(bar);
    expect(onFilters).toHaveBeenLastCalledWith({ recorded: '' });
    fireEvent.click(within(section).getByRole('radio', { name: 'Modified' }));
    fireEvent.click(within(section).getByRole('button', { name: 'Jun 10, 2025: 7 inputs' }));
    expect(onFilters).toHaveBeenLastCalledWith({ modified: '2025-06-10' });
  });

  test('the calendar: a shortcut, and only one end once it closes', async () => {
    const onFilters = vi.fn();
    render(<Page onFilters={onFilters}/>);
    const first = await waitFor(() => {
      const field = screen.getByLabelText('First day recorded');
      expect(field).toBeEnabled();
      return field;
    });
    fireEvent.focus(first);
    fireEvent.click(await screen.findByText('Past week'));
    const { from, to } = date_shortcuts().find(s => s.label === 'Past week');
    expect(onFilters).toHaveBeenLastCalledWith({ recorded: `${from}..${to}` });
    fireEvent.click(screen.getByRole('button', { name: 'Clear the days recorded' }));
    expect(onFilters).toHaveBeenLastCalledWith({ recorded: '' });

    onFilters.mockClear();
    fireEvent.focus(first);
    fireEvent.change(first, { target: { value: '2025-03-02' } });
    // still picking
    expect(onFilters).not.toHaveBeenCalled();
    fireEvent.keyDown(first, { key: 'Escape' });
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(onFilters).toHaveBeenLastCalledWith({ recorded: '2025-03-02..' }));
  });

  test('says when there are no dates yet, and is not there on older servers', () => {
    const none = { count: 0, unknown: 4, days: [] };
    const { unmount } = render(<Page answer={{ recorded: none, modified: none }}/>);
    expect(screen.getByText(/No dates yet/)).toBeInTheDocument();
    unmount();
    render(<Page answer={null}/>);
    expect(screen.queryByRole('region', { name: 'Date' })).not.toBeInTheDocument();
  });
});
