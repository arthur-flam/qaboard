import { useState } from 'react';
import fixture from '../../../../../tests/fixtures/tuning-config.json';
import { describe, expect, it } from 'vitest';
import { screen, fireEvent, within } from '@testing-library/react';

import { OptimizeSetup } from '../OptimizeSetup';
import { check, parse, template } from '../optimize_config';
import { catalog_from } from '../params';
import { renderWithProviders } from '../../../test-utils';

const Harness = ({ initial, ...props }) => {
  const [value, setValue] = useState(initial);
  return <>
    <OptimizeSetup value={value} onChange={setValue} {...props}/>
    <button onClick={() => setValue(value.replace(/^evaluations: \d+$/m, 'evaluations: 50'))}>edit the YAML</button>
    <pre data-testid="yaml">{value}</pre>
  </>;
};

describe('OptimizeSetup number fields', () => {
  it('keep what users type, and follow the YAML when it changes elsewhere', () => {
    renderWithProviders(<Harness initial={template()}/>);
    const field = screen.getByLabelText('Evaluations');
    // empty: what's recommended
    expect(field).toHaveValue('');

    // a valid number is written to the YAML, the text stays as typed
    fireEvent.change(field, { target: { value: '4.' } });
    expect(screen.getByTestId('yaml').textContent).toMatch(/^evaluations: 4$/m);
    expect(field).toHaveValue('4.');
    // not yet a number: the YAML keeps the last one
    fireEvent.change(field, { target: { value: '4e' } });
    expect(field).toHaveValue('4e');
    expect(screen.getByTestId('yaml').textContent).toMatch(/^evaluations: 4$/m);

    fireEvent.click(screen.getByText('edit the YAML'));
    expect(field).toHaveValue('50');
  });
});

describe('OptimizeSetup with what the project describes', () => {
  const catalog = catalog_from(fixture.answers.one);
  const metrics = { available_metrics: { loss: { label: 'Loss', smaller_is_better: true }, latency_ms: { label: 'Latency', smaller_is_better: true } }, default_metric: 'loss' };
  const config = () => parse(screen.getByTestId('yaml').textContent).config;
  const show = (props = {}) => renderWithProviders(<Harness initial={template(metrics)} metrics={metrics} described={catalog} project_params={{ catalog, answered: true, changes: {} }} tests={12} {...props}/>);
  const pick = names => {
    fireEvent.click(screen.getByTestId('choose-parameters'));
    for (const name of names) fireEvent.click(screen.getByRole('checkbox', { name }));
    fireEvent.click(screen.getByRole('button', { name: /^Add \d+ parameter/ }));
  };

  it('picks parameters, with nothing to write: their type, range and current value are known', () => {
    show();
    pick(['denoise.strength', 'color.gamma']);
    expect(config().search_space).toEqual({ 'denoise.strength': null, 'color.gamma': null });
    expect(check(config(), { metrics, catalog })).toEqual([]);
    expect(screen.getByTestId('parameter-denoise.strength')).toHaveTextContent('now 0.35');
    // a table of numbers is a curve, drawn as the search may bend it
    expect(within(screen.getByTestId('parameter-color.gamma')).getByTestId('curve-preview')).toBeInTheDocument();
    // one number, a curve of 4 points: as many runs as it takes
    expect(screen.getByTestId('optimize-runs')).toHaveTextContent(/evaluations × 12 tests/);
  });

  it("explains what can't be picked, and takes a whole block without it", () => {
    show();
    fireEvent.click(screen.getByTestId('choose-parameters'));
    const found = screen.getByTestId('parameters-found');
    expect(within(found).getByRole('checkbox', { name: 'denoise.chip' })).toBeDisabled();
    expect(found).toHaveTextContent("Read-only: the project says it can't be changed");
    expect(found).toHaveTextContent('It decides which other parameters exist');
    fireEvent.click(within(within(found).getByRole('region', { name: 'denoise' })).getByRole('checkbox', { name: /^denoise\s*\d/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Add \d+ parameter/ }));
    expect(Object.keys(config().search_space)).toEqual(['denoise.strength', 'denoise.radius', 'denoise.kernel', 'denoise.bypass']);
  });

  it('bends a curve as people like: each family keeps only the settings it has', () => {
    show();
    pick(['color.gamma']);
    const row = () => within(screen.getByTestId('parameter-color.gamma'));
    const bends = () => row().getByLabelText('How color.gamma bends');
    const gamma = () => config().search_space['color.gamma'];
    const choose = id => fireEvent.change(bends(), { target: { value: id } });
    expect([...bends().options].map(o => o.textContent)).toEqual(['Smooth', 'Straight lines', 'Cubic spline', 'Bézier', 'B-spline', 'Tone', 'Your own basis']);
    const drawn = () => row().getByTestId('curve-preview').querySelector('svg').innerHTML;
    const smooth = drawn();
    for (const id of ['linear', 'cubic', 'bezier', 'bspline', 'tone']) {
      choose(id);
      expect(gamma().curve).toBe(id);
      expect(check(config(), { metrics, catalog })).toEqual([]);
      expect(drawn()).not.toBe(smooth);
    }
    // two numbers, no points to choose
    expect(row().queryByLabelText(/How many points/)).toBeNull();
    // the default isn't written
    choose('smooth');
    expect(gamma()?.curve).toBeUndefined();
    expect(drawn()).toBe(smooth);
  });

  it('takes vectors of their own to mix', () => {
    show();
    pick(['color.gamma']);
    const row = () => within(screen.getByTestId('parameter-color.gamma'));
    fireEvent.change(row().getByLabelText('How color.gamma bends'), { target: { value: 'basis' } });
    const size = catalog.params.get('color.gamma').values[0].value.length;
    const vector = f => Array.from({ length: size }, (_, i) => f(i)).join(' ');
    const field = row().getByLabelText('The basis of color.gamma');
    fireEvent.change(field, { target: { value: '1 2 3' } });
    expect(row().getByRole('button', { name: 'Use these vectors' })).toBeDisabled();
    fireEvent.change(field, { target: { value: `${vector(() => 1)}\n${vector(i => i)}` } });
    fireEvent.click(row().getByRole('button', { name: 'Use these 2 vectors' }));
    expect(config().search_space['color.gamma'].basis).toHaveLength(2);
    expect(check(config(), { metrics, catalog })).toEqual([]);
    expect(row().getByTestId('curve-preview')).toBeInTheDocument();
  });

  it('searches mostly near the current value when the range is the type rather than what is useful, unless told not to', () => {
    show();
    pick(['color.exposure']);
    const row = () => within(screen.getByTestId('parameter-color.exposure'));
    // by default: nothing is written
    expect(screen.getByTestId('parameter-color.exposure')).toHaveTextContent(/Most tries are near 220, as the range goes to \d+ times that/);
    expect(config().search_space['color.exposure']).toBeNull();
    fireEvent.click(row().getByRole('button', { name: 'Search evenly' }));
    expect(config().search_space['color.exposure']).toEqual({ focus: false });
    expect(check(config(), { metrics, catalog })).toEqual([]);
    fireEvent.click(row().getByRole('button', { name: 'Search mostly near 220' }));
    expect(config().search_space['color.exposure'] ?? {}).toEqual({});
  });

  it('asks for a focus where there is none by default', () => {
    show();
    pick(['denoise.strength']);
    const row = () => within(screen.getByTestId('parameter-denoise.strength'));
    expect(row().queryByRole('button', { name: 'Search evenly' })).toBeNull();
    fireEvent.click(row().getByRole('button', { name: 'More settings of denoise.strength' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Mostly near its current value, 0.35/ }));
    expect(config().search_space['denoise.strength']).toEqual({ focus: true });
    fireEvent.click(row().getByRole('button', { name: 'Search evenly' }));
    expect(config().search_space['denoise.strength'] ?? {}).toEqual({});
  });

  it('says when metrics are noisy, and which library searches', () => {
    show();
    const noisy = screen.getByRole('checkbox', { name: /My metrics are noisy/ });
    fireEvent.click(noisy);
    expect(config().noisy).toBe(true);
    fireEvent.click(noisy);
    expect('noisy' in config()).toBe(false);
    fireEvent.click(screen.getByTestId('optimize-advanced'));
    const sampler = screen.getByLabelText('How the search picks values');
    expect(sampler).toHaveValue('auto');
    for (const { value } of [...sampler.options].slice(1)) {
      fireEvent.change(sampler, { target: { value } });
      expect(config().solver.sampler).toBe(value);
      expect(check(config(), { metrics, catalog }).filter(e => e.path[0] === 'solver')).toEqual([]);
    }
  });

  it('stops early when the search has nothing more to win, unless the YAML says after how many evaluations', () => {
    show({ initial: `${template(metrics)}\nearly_stopping: {patience: 12}\n` });
    fireEvent.click(screen.getByTestId('optimize-advanced'));
    expect(screen.getByLabelText('Patience')).toHaveValue('12');
    fireEvent.click(screen.getByRole('button', { name: 'Let the search decide' }));
    expect(config().early_stopping).toBe(true);
    expect(screen.queryByLabelText('Patience')).toBeNull();
    const early = screen.getByRole('checkbox', { name: 'Stop early when it stops improving' });
    fireEvent.click(early);
    expect('early_stopping' in config()).toBe(false);
    fireEvent.click(early);
    expect(config().early_stopping).toBe(true);
  });

  it('keeps a metric within a limit', () => {
    show();
    fireEvent.change(screen.getByLabelText('Add a limit'), { target: { value: 'latency_ms' } });
    fireEvent.change(within(screen.getByTestId('limit-latency_ms')).getByRole('textbox'), { target: { value: '20' } });
    expect(config().constraints).toEqual({ latency_ms: { max: 20 } });
    expect(screen.getByTestId('limit-latency_ms')).toHaveTextContent(/in every run/);
  });
});
