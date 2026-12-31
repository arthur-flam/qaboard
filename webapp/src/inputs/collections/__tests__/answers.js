// What the server says of a collection apart from the collection itself, for the tests of its page
export const summary = (fields = {}) => ({
  version: 2, inputs: 3, members: 3, regions: 0, region_inputs: 0, kinds: [{ kind: 'image', count: 3 }], location: '/data', here: 0, folders: [], metadata: [],
  annotations: { annotated: 0, of: 3, labels: [] }, region_types: [], region_labels: [], missing_files: 0, never_run: 0, ...fields,
});

// `/api/v1/collections/7/summary?...` => an answer, undefined for the other URLs. For fakes that answer by the start of the URL
export const collection_part = url => {
  const part = /\/api\/v1\/collections\/\w+\/(summary|batches)\b/.exec(url)?.[1];
  return part === 'summary' ? summary() : part === 'batches' ? { batches: [], more: false } : undefined;
};
