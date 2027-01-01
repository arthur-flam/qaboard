// @ts-check
// What batches are called
// A user's local batches are "@user| label": "user 🏠 label", or "user 🏠" for their default one
/** @import { AnyBatch } from "../api/types" */
/** @typedef {Partial<Pick<AnyBatch, "label" | "data">>} Named  what we need of a batch to call it */

/** @type {(batch: Named & { label: string }) => string | null} */
export const local_batch_user = batch => (batch.data || {}).type === 'local' || !!batch.label.match(/^@.+\| .+/)
  ? batch.label.replace('@', '').split('| ')[0]
  : null;
/**
 * An automated tuning's evaluation runs in a batch of its own: {experiment: the label of the tuning's batch, number}, else null.
 * People know it as "tune-int8 · evaluation 12", never by its label.
 * @type {(batch?: { data?: any } | null) => { experiment: string, number: number } | null}
 */
export const evaluation_of = batch => {
  const { evaluation_of: experiment, evaluation: number } = batch?.data ?? {};
  return typeof experiment === 'string' && experiment && typeof number === 'number' ? { experiment, number } : null;
};

/**
 * The batches to list: without an automated tuning's evaluations when its own batch is there, as it says everything of them. Its
 * report opens the batches of those that failed.
 * @template {{ label: string, data?: any, project?: string, commit?: { id?: string } | null }} B
 * @param {B[]} batches
 * @returns {B[]}
 */
export const without_evaluations = batches => {
  // (lists across commits give each batch its commit)
  const key = (/** @type {B} */ batch, /** @type {string} */ label) => `${batch.project ?? ''}|${batch.commit?.id ?? ''}|${label}`;
  const listed = new Set(batches.map(b => key(b, b.label)));
  return batches.filter(b => {
    const evaluation = evaluation_of(b);
    return !evaluation || !listed.has(key(b, evaluation.experiment));
  });
};
/** The labels of a commit's batches to list: see above. @type {(batches?: Record<string, { data?: any } | null> | null) => string[]} */
export const listed_labels = batches => without_evaluations(Object.entries(batches ?? {}).map(([label, batch]) => ({ label, data: batch?.data }))).map(b => b.label);

// What a batch is called wherever the UI shows it. The CI's batch is labeled "default": the UI calls it "default" too,
// never "CI batch" (a small CI tag next to it can say that the CI ran it). Local batches are "@alice| name": "name",
// "local run" for their default one, or with `with_user`, "alice 🏠 name" ("alice 🏠" for their default one).
/** @type {(batch?: Named | null, options?: { with_user?: boolean }) => string} */
export const batch_name = (batch, { with_user = false } = {}) => {
  const label = batch?.label ?? 'default';
  const evaluation = evaluation_of(batch);
  if (evaluation) return `${batch_name({ label: evaluation.experiment }, { with_user }).trim()} · evaluation ${evaluation.number}`;
  if (with_user) {
    const user = local_batch_user({ ...batch, label });
    if (user !== null) {
      const own = label.replace('@', '').split('| ')[1];
      return own && own !== 'default' ? `${user} 🏠 ${own}` : `${user} 🏠`;
    }
    return label;
  }
  const local = label.match(/^@[^|]+\| (.*)$/);
  if (local) return local[1] === 'default' ? 'local run' : local[1];
  return label;
};
// with the user of local batches
/** @type {(batch?: Named | null) => string} */
export const pretty_label = batch => batch_name(batch, { with_user: true })
