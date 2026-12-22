/**
 * The parameters a project describes (its params() hook): the catalog the form merges from each configuration's list,
 * the checks of values, and the table's suggestions and hints.
 * Run with: cd webapp && npm test -- params
 */
import { useState } from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { catalog_from, check_row, closest_name, describe_configuration, describe_current, describe_partial, describe_source, describe_type, matching_params, refused_values, runs_with_partial, structural_changes, suggest_values, no_catalog } from '../params';
import { check_value, parse_value } from '../values';
import { ParametersTable } from '../ParametersTable';
import { row } from '../model';

// What `qa batch --params` answers for examples/tuning-params, shortened
const answer = {
  version: 1,
  available: true,
  warnings: [],
  configurations: [
    { configs: ['base.yaml'], tests: 6, params: [
      { key: 'denoise.__Version__', type: 'Categorical', value: '1.1.0', categories: ['Custom', '1.1.0', '1.2.0'], structural: true, source: { path: 'configs/base.yaml' } },
      { key: 'denoise.strength', type: 'Real', value: 0.35, min: 0, max: 1, description: 'Blend', source: { path: 'configs/base.yaml' } },
      { key: 'sharpen.gain', type: 'Real', value: 1.0, min: 0, max: 3, source: { path: 'configs/base.yaml' } },
      { key: 'sensor.channels', type: 'Integer', value: 4, readonly: true, source: { path: 'blocks/sensor.yaml', comment: 'version 1.1.0' } },
      { key: 'color.matrix', type: 'Real', shape: [3, 3], min: -4, max: 4, value: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
    ] },
    { configs: ['base.yaml', 'night.yaml'], tests: 6, params: [
      { key: 'denoise.__Version__', type: 'Categorical', value: '1.2.0', categories: ['Custom', '1.1.0', '1.2.0'], structural: true, source: { path: 'configs/night.yaml' } },
      { key: 'denoise.strength', type: 'Real', value: 0.6, min: 0, max: 1, description: 'Blend', source: { path: 'configs/night.yaml' } },
      { key: 'denoise.chroma_sigma', type: 'Real', value: 20, min: 0, max: 64 },
      { key: 'sharpen.gain', type: 'Real', value: 1.0, min: 0, max: 3, source: { path: 'configs/base.yaml' } },
    ] },
  ],
};

describe('what one configuration is made of', () => {
  it('splits the extra parameters from the configuration files', () => {
    expect(describe_configuration([{ retry: 3 }, { flags: ['-fast'] }, 'configs/base.yaml', 'configs/night.yaml'])).toEqual({
      extras: [{ key: 'retry', value: '3' }, { key: 'flags', value: '["-fast"]' }],
      files: ['configs/base.yaml', 'configs/night.yaml'],
    });
    expect(describe_configuration(undefined)).toEqual({ extras: [], files: [] });
  });
});

describe('the catalog of parameters', () => {
  const catalog = catalog_from(answer);

  it('merges the configurations by key', () => {
    expect(catalog.available).toBe(true);
    expect(catalog.total_tests).toBe(12);
    expect(catalog.configurations.map(c => c.label)).toEqual(['base.yaml', 'base.yaml + night.yaml']);
    const strength = catalog.params.get('denoise.strength');
    expect(strength.values.map(v => [v.value, v.tests])).toEqual([[0.35, 6], [0.6, 6]]);
    expect(describe_current(strength)).toBe('now 0.35 in base.yaml · 0.6 in base.yaml + night.yaml');
    expect(describe_current(catalog.params.get('sharpen.gain'))).toBe('now 1');
    expect(describe_type(strength)).toBe('Real, 0–1');
    expect(describe_type(catalog.params.get('color.matrix'))).toBe('Real 3×3 matrix, -4 to 4');
    expect(describe_type(catalog.params.get('sensor.channels'))).toBe('Integer · read-only');
  });

  it('says where the values come from, short with the full path for the tooltip', () => {
    // the last two folders say which file of the project's configuration it is, without the repository's path
    expect(describe_source({ values: [{ sources: [{ path: 'isp/configs/denoise/config.yaml' }] }] }))
      .toEqual({ short: 'denoise/config.yaml', full: 'isp/configs/denoise/config.yaml' });
    expect(describe_source(catalog.params.get('sensor.channels')))
      .toEqual({ short: 'blocks/sensor.yaml (version 1.1.0)', full: 'blocks/sensor.yaml, version 1.1.0' });
    expect(describe_source({ values: [{ sources: [] }] })).toBe(null);
  });

  it('says which parameters only some configurations have', () => {
    expect(catalog.params.get('denoise.chroma_sigma').partial).toEqual(['base.yaml + night.yaml']);
    expect(describe_partial(catalog.params.get('denoise.chroma_sigma'), 12)).toBe('Only in 6 tests of 12 (base.yaml + night.yaml)');
    expect(catalog.params.get('denoise.strength').partial).toBe(null);
  });

  it('counts the runs when tests get only the parameters they have', () => {
    const rows = (...pairs) => pairs.map(([key, values]) => ({ ...row(key), values }));
    // night tests: 2 × 2 values; the others: 2 values of strength only
    expect(runs_with_partial(catalog, [rows(['denoise.chroma_sigma', [10, 30]], ['denoise.strength', [0.4, 0.5]])], 12)).toBe(6 * 4 + 6 * 2);
    // nothing partial, or another list of tests: the usual count
    expect(runs_with_partial(catalog, [rows(['denoise.strength', [0.4, 0.5]])], 12)).toBe(null);
    expect(runs_with_partial(catalog, [rows(['denoise.chroma_sigma', [10, 30]])], 7)).toBe(null);
  });

  it('counts once the tests that have none of the parameters of several sets', () => {
    const only_night = value => [{ ...row('denoise.chroma_sigma'), values: [value] }];
    expect(runs_with_partial(catalog, [only_night(10), only_night(30)], 12)).toBe(6 * 2 + 6);
  });

  it('without a hook, or nothing picked', () => {
    expect(catalog_from({ version: 1, available: false, configurations: [] }).available).toBe(false);
    expect(catalog_from(undefined).available).toBe(false);
    expect(matching_params(no_catalog, 'a')).toEqual([]);
  });

  it('suggests names as people type', () => {
    expect(matching_params(catalog, 'denoise.str').map(p => p.key)).toEqual(['denoise.strength']);
    expect(matching_params(catalog, 'gain').map(p => p.key)).toEqual(['sharpen.gain']);
    // in the description too
    expect(matching_params(catalog, 'blend').map(p => p.key)).toEqual(['denoise.strength']);
    expect(closest_name(catalog, 'sharpen.gian')).toBe('sharpen.gain');
    expect(closest_name(catalog, 'something.else')).toBe(null);
  });

  it('refuses the values the description refuses', () => {
    expect(check_row(catalog, 'sharpen.gain', [0.8, 4]).errors).toEqual([{ value: 4, error: '4 is above the maximum, 3' }]);
    expect(check_row(catalog, 'sharpen.gian', [1]).suggestion).toBe('sharpen.gain');
    expect(refused_values(catalog, [[row('sharpen.gain', [0.8, 4]), row('sensor.channels', [6]), row('unknown', [1])]])).toEqual([
      'sharpen.gain: 4 is above the maximum, 3',
      'sensor.channels: read-only: the project sets it',
    ]);
  });

  it('asks again with the structural parameters given one value', () => {
    expect(structural_changes(catalog, [[row('denoise.__Version__', ['1.2.0']), row('sharpen.gain', [1])]])).toEqual({ 'denoise.__Version__': '1.2.0' });
    expect(structural_changes(catalog, [[row('denoise.__Version__', ['1.1.0', '1.2.0'])]])).toEqual({});
    expect(structural_changes(catalog, [[row('denoise.__Version__', ['9.9'])]])).toEqual({});
  });

  it('suggests a few values to start from, the current ones first', () => {
    const strength = catalog.params.get('denoise.strength');
    expect(suggest_values(strength)).toEqual([0.35, 0.6, 0, 0.25, 0.5]);
    const channels = catalog.params.get('sensor.channels'); // read-only: any value would be refused
    expect(suggest_values(channels)).toEqual([]);
    const matrix = catalog.params.get('color.matrix');
    expect(suggest_values(matrix)).toEqual([matrix.values[0].value]); // a matrix: its current value only
    expect(suggest_values(null)).toEqual([]);
  });
});

describe('checking a value against its description', () => {
  it('checks types, ranges, options and matrices', () => {
    expect(check_value(2, { type: 'Integer', min: 1, max: 5 })).toBe(null);
    expect(check_value(2.5, { type: 'Integer' })).toBe('2.5 is not a whole number');
    expect(check_value(0, { type: 'Integer', min: 1 })).toBe('0 is below the minimum, 1');
    expect(check_value('a', { type: 'Real' })).toBe('a is not a number');
    expect(check_value(true, { type: 'Bool' })).toBe(null);
    expect(check_value(1, { type: 'Bool' })).toBe('1 is not true or false');
    expect(check_value('box', { type: 'Categorical', categories: ['box', 'gaussian'] })).toBe(null);
    expect(check_value('median', { type: 'Categorical', categories: ['box', 'gaussian'] })).toBe('median is not one of box, gaussian');
    expect(check_value([[1, 2], [3, 4]], { type: 'Real', shape: [2, 2] })).toBe(null);
    expect(check_value([0, 0, 0], { type: 'Integer', shape: [1, 3] })).toBe(null);
    expect(check_value([[1, 2]], { type: 'Real', shape: [2, 2] })).toBe('[[1, 2]] is not a 2×2 matrix');
    expect(check_value([[1, 9], [0, 0]], { type: 'Real', shape: [2, 2], max: 4 })).toBe('in the matrix: 9 is above the maximum, 4');
  });

  it('parse_value checks with a description', () => {
    expect(parse_value('4', { type: 'Real', max: 3 })).toEqual({ value: 4, error: '4 is above the maximum, 3' });
    expect(parse_value('4')).toEqual({ value: 4, error: null });
  });
});

describe('the table, with the project\'s parameters', () => {
  const Table = ({ initial = '' }) => {
    const [text, setText] = useState(initial);
    return <ParametersTable value={text} onChange={setText} catalog={catalog_from(answer)}/>;
  };

  it('suggests the project\'s parameters, with their type and current values', () => {
    render(<Table/>);
    const name = screen.getByRole('combobox', { name: 'Parameter name' });
    fireEvent.focus(name);
    fireEvent.change(name, { target: { value: 'denoise.str' } });
    const suggestions = screen.getByTestId('parameters-suggestions');
    expect(within(suggestions).getByText('denoise.strength')).toBeInTheDocument();
    expect(within(suggestions).getByText(/now 0.35 in base.yaml/)).toBeInTheDocument();
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(name).toHaveValue('denoise.strength');
    expect(screen.getByTestId('parameters-about')).toHaveTextContent('Real, 0–1 · now 0.35 in base.yaml · 0.6 in base.yaml + night.yaml · from configs/base.yaml · configs/night.yaml · “Blend”');
  });

  it('keeps a name of your own on Tab, and says there are more suggestions than shown', () => {
    const Many = () => {
      const [text, setText] = useState('');
      const params = Array.from({ length: 12 }, (_, i) => ({ key: `gain${i}`, type: 'Real', value: 1 }));
      return <ParametersTable value={text} onChange={setText} catalog={catalog_from({ available: true, configurations: [{ configs: [], tests: 1, params }] })}/>;
    };
    render(<Many/>);
    const name = screen.getByRole('combobox', { name: 'Parameter name' });
    fireEvent.focus(name);
    fireEvent.change(name, { target: { value: 'gain' } });
    expect(within(screen.getByTestId('parameters-suggestions')).getAllByRole('option')).toHaveLength(8);
    expect(screen.getByTestId('parameters-suggestions')).toHaveTextContent('4 more parameters');
    fireEvent.keyDown(name, { key: 'Tab' });
    expect(name).toHaveValue('gain');
    // chosen with the arrows: Tab takes it, and screen readers hear which one it is
    fireEvent.keyDown(name, { key: 'ArrowDown' });
    expect(document.getElementById(name.getAttribute('aria-activedescendant'))).toHaveTextContent('gain1');
    fireEvent.keyDown(name, { key: 'Tab' });
    expect(name).toHaveValue('gain1');
  });

  it('says what the project refuses, and what it doesn\'t know', () => {
    render(<Table initial={'{"sharpen.gain": [0.8, 4], "sharpen.gian": [1], "denoise.chroma_sigma": [10]}'}/>);
    expect(screen.getByTestId('parameters-refused')).toHaveTextContent('4 is above the maximum, 3');
    expect(screen.getByTestId('parameters-unknown')).toHaveTextContent('Did you mean');
    fireEvent.click(within(screen.getByTestId('parameters-unknown')).getByRole('button'));
    expect(screen.getAllByRole('combobox', { name: 'Parameter name' })[1]).toHaveValue('sharpen.gain');
    expect(screen.getByTestId('parameters-partial')).toHaveTextContent('Only in 6 tests of 12 (base.yaml + night.yaml): the others run without it, once.');
  });

  it('offers evenly spaced values for numbers and free text, not for String, Bool or Categorical', () => {
    render(<Table initial={'{"denoise.strength": [0.3], "denoise.__Version__": ["1.1.0"], "sensor.channels": [4], "my.own.flag": [2]}'}/>);
    // Real and Integer: the range icon is there; Categorical: it isn't; a name the project doesn't know: it is,
    // since we can't tell its type. The trash is there for all four.
    expect(screen.getByRole('button', { name: 'Evenly spaced values for denoise.strength' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Evenly spaced values for sensor.channels' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Evenly spaced values for my.own.flag' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Evenly spaced values for denoise.__Version__' })).not.toBeInTheDocument();
    for (const key of ['denoise.strength', 'denoise.__Version__', 'sensor.channels', 'my.own.flag'])
      expect(screen.getByRole('button', { name: `Remove ${key}` })).toBeInTheDocument();
  });

  it('starts the evenly spaced values at the parameter\'s min and max', () => {
    render(<Table initial='{"denoise.strength": [0.3]}'/>);
    fireEvent.click(screen.getByRole('button', { name: 'Evenly spaced values for denoise.strength' }));
    const range = screen.getByTestId('parameters-range');
    // one existing value: From stays at it; To starts at the project's maximum, not at 1
    expect(within(range).getByLabelText('From')).toHaveValue('0.3');
    expect(within(range).getByLabelText('To')).toHaveValue('1');
    fireEvent.change(within(range).getByLabelText('From'), { target: { value: '0' } });
    expect(within(range).getByTestId('parameters-range-preview')).toHaveTextContent('0, 0.25, 0.5, 0.75, 1');
  });

  it('starts From and To at 0 and 1 when the project says nothing', () => {
    render(<Table initial='{"my.own.flag": []}'/>);
    fireEvent.click(screen.getByRole('button', { name: 'Evenly spaced values for my.own.flag' }));
    const range = screen.getByTestId('parameters-range');
    expect(within(range).getByLabelText('From')).toHaveValue('0');
    expect(within(range).getByLabelText('To')).toHaveValue('1');
  });

  it('starts whole numbers on for an Integer, since it has no decimals', () => {
    render(<Table initial='{"sensor.channels": [4]}'/>);
    fireEvent.click(screen.getByRole('button', { name: 'Evenly spaced values for sensor.channels' }));
    expect(screen.getByLabelText('Whole numbers')).toBeChecked();
    expect(screen.getByLabelText('Whole numbers')).toBeDisabled();
  });

  it('leaves whole numbers off for a Real, where the values between matter', () => {
    render(<Table initial='{"denoise.strength": [0.3]}'/>);
    fireEvent.click(screen.getByRole('button', { name: 'Evenly spaced values for denoise.strength' }));
    expect(screen.getByLabelText('Whole numbers')).not.toBeChecked();
    expect(screen.getByLabelText('Whole numbers')).not.toBeDisabled();
  });
});
