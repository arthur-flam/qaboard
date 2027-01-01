/**
 * What batches are called, and which ones lists show.
 * Run with: cd webapp && npm test -- batchName
 */
import { batch_name, evaluation_of, listed_labels, pretty_label, without_evaluations } from '../batchName';
import { available_batch } from '../../selectors/batches';

const evaluation = (number, more = {}) => ({ label: `tune-int8-eval${number}`, data: { evaluation_of: 'tune-int8', evaluation: number }, ...more });

describe('the evaluations of an automated tuning', () => {
  it('are named after it, from what the batch says, not from its label', () => {
    expect(batch_name(evaluation(12))).toBe('tune-int8 · evaluation 12');
    expect(pretty_label(evaluation(12))).toBe('tune-int8 · evaluation 12');
    expect(batch_name({ label: 'x-eval3', data: {} })).toBe('x-eval3');
    expect(evaluation_of({ label: 'x-eval3', data: {} })).toBeNull();
    expect(pretty_label({ label: '@alice| tune-eval2', data: { evaluation_of: '@alice| tune', evaluation: 2 } })).toBe('alice 🏠 tune · evaluation 2');
  });

  it("aren't listed next to their experiment, only when it's missing", () => {
    const tune = { label: 'tune-int8', data: { optimization: true } };
    expect(without_evaluations([evaluation(2), tune, evaluation(3)])).toEqual([tune]);
    expect(without_evaluations([evaluation(2)])).toHaveLength(1);
    expect(listed_labels({ default: { data: {} }, 'tune-int8': tune, 'tune-int8-eval2': evaluation(2) })).toEqual(['default', 'tune-int8']);
    expect(listed_labels(null)).toEqual([]);
  });

  it('across commits, each goes with the experiment of its own commit', () => {
    const on = (batch, id) => ({ ...batch, project: 'p', commit: { id } });
    const tune = { label: 'tune-int8', data: {} };
    expect(without_evaluations([on(tune, 'a'), on(evaluation(1), 'a'), on(evaluation(1), 'b')]).map(b => b.commit.id)).toEqual(['a', 'b']);
  });

  it('are never what a commit shows first', () => {
    const batches = { 'tune-int8-eval2': evaluation(2), 'tune-int8': { label: 'tune-int8', data: {} } };
    expect(available_batch({ batches }, 'default')).toBe('tune-int8');
    // the one people open is shown
    expect(available_batch({ batches }, 'tune-int8-eval2')).toBe('tune-int8-eval2');
  });
});
