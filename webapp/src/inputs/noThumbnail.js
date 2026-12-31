// Why inputs have no thumbnail: asked once per input, however many times it shows, and remembered until lists are refreshed (a run may have sent
// a preview since, a file may be back)
import { resetAfterEachTest } from "../testState";

const reasons = new Map(), asking = new Map();
resetAfterEachTest(() => { reasons.clear(); asking.clear(); });
// about the server now, not about the input
const passing = ['busy', 'unknown', 'thumbnail_failed'];

// `url`: the thumbnail's, like for what's below. undefined when it isn't known
export const known_reason = url => reasons.get(url);

// `ask`: () => thumbnail_retry's answer
export const reason_of = (url, ask) => {
  if (reasons.has(url)) return Promise.resolve({ retry: false, ...reasons.get(url) });
  if (!asking.has(url)) asking.set(url, ask().then(answer => {
    const { retry, ...problem } = answer;
    if (!retry && !passing.includes(problem.reason)) reasons.set(url, problem);
    return answer;
  }).finally(() => asking.delete(url)));
  return asking.get(url);
};

const lists = ['inputs', 'collections', 'collection-inputs', 'annotations-browse'];
// loaded again: not the next page of a list, nor what we wrote in it
const is_refresh = ({ type, action, query }) => type === 'updated' && action.type === 'success' && !action.manual && query.state.dataUpdateCount > 1
  && !query.state.fetchMeta?.fetchMore && lists.includes(query.queryKey[0]) && typeof query.queryKey[2] !== 'string';
const followed = new WeakSet();
export const forget_on_refresh = queryClient => {
  if (followed.has(queryClient)) return;
  followed.add(queryClient);
  queryClient.getQueryCache().subscribe(event => { if (is_refresh(event)) reasons.clear(); });
};
