// @ts-check
// The batches that ran on a collection, in words (RunsOnIt.jsx)
import { relative } from "../dates";

/** @import { CollectionBatch } from "../../api/schema" */

/**
 * Whether we can say that none ran on this version. Runs from before they said their version: we can't tell
 * @param {number} version
 * @param {CollectionBatch[]} batches
 */
export const has_not_run = (version, batches) => batches.length > 0 && batches.every(batch => !!batch.versions?.length && !batch.versions.map(Number).includes(version));

/**
 * In a few words: what we know of them. `batches`: the newest first. `has_more`: there can be others, older or of other projects
 * @param {{ version: number, batches: CollectionBatch[], is_known: boolean, has_more: boolean }} answer
 */
export const runs_words = ({ version, batches, is_known, has_more }) => {
  if (batches.length === 0) return !is_known || has_more ? 'Batches' : 'No batch ran on it';
  if (has_not_run(version, batches) && !has_more) return `@${version} has not run yet`;
  return `Last run ${relative(batches[0].last_run_at)}`;
};
