// What people mark is never lost because the server didn't answer: it stays on the image, and is sent again until it's saved, sooner when
// people ask or the network is back. What's refused (403, 409...) is the caller's to say: sending it again wouldn't help.
import { create } from "zustand";
import { Intent } from "@blueprintjs/core";

import { errorMessage, errorStatus, isRetryable } from "../api/http";
import { resetAfterEachTest } from "../testState";
import { toaster } from "../toaster";
import { plural_number } from "../utils/plural";

// between two tries, the last one from then on
const delays = [1000, 2000, 4000, 8000, 15000, 30000];

// how many changes wait for another try, and why. `held`: those of someone who isn't signed in anymore (NotTheirs), that aren't about who is
export const useUnsavedStore = create()(() => ({ waiting: 0, why: '', held: 0 }));

// Not sent: it would be as someone else. `name`: whose change it is. `signed_in`: whether another person is
export class NotTheirs extends Error {
  constructor({ name, signed_in }) {
    super('Not sent as someone else');
    Object.assign(this, { name_of: name, signed_in });
  }
}

// Nobody is signed in: once they are again
export class SignedOut extends Error {
  constructor() {
    super('Signed out');
    this.response = { status: 401, data: { error: "You're signed out." } };
  }
}

// what ends the pauses
const paused = new Set();
export const try_now = () => [...paused].forEach(go => go());
const pause = delay => new Promise(resolve => {
  const go = () => {
    clearTimeout(timer);
    paused.delete(go);
    window.removeEventListener('online', go);
    resolve();
  };
  const timer = setTimeout(go, delay);
  paused.add(go);
  window.addEventListener('online', go);
});

// closing the page would lose them: browsers ask
const warn = event => event.preventDefault();
// those that wait: {why} or {held: the NotTheirs}
const waits = new Set();
// how many of them the person who signed in since was told about
let told = 0;
const say = () => {
  const all = [...waits], held = all.filter(wait => wait.held), others = all.filter(wait => !wait.held);
  useUnsavedStore.setState({ waiting: others.length, why: others.at(-1)?.why ?? '', held: held.length });
  if (all.length > 0) window.addEventListener('beforeunload', warn);
  else window.removeEventListener('beforeunload', warn);
  const theirs = held.filter(({ held: { signed_in } }) => signed_in);
  const is_more = theirs.length > told;
  told = theirs.length;
  if (!is_more) return;
  const names = [...new Set(theirs.map(({ held: { name_of } }) => name_of || 'who was signed in before'))].join(', ');
  toaster.show({
    message: `Not saved: ${plural_number(theirs.length, 'change')} of ${names}. Nothing is sent as you: it waits in this tab until they sign in again, and is lost if the tab is closed.`,
    icon: 'person', intent: Intent.WARNING, timeout: 15000,
  }, 'changes-held');
};
resetAfterEachTest(() => { paused.clear(); waits.clear(); told = 0; });

// `task(again)`: `again` when a try failed before: the server may have done it, and its answer got lost
// `ready(signed_out)`: before each try, throws when it can't be sent, e.g. NotTheirs. `signed_out`: the server said so at the last one
export const keep_trying = async (task, ready) => {
  const wait = {};
  let failed = 0, tried = false, signed_out = false;
  try {
    for (;;) {
      try {
        await ready?.(signed_out);
        signed_out = false;
        const again = tried;
        tried = true;
        return await task(again);
      } catch (error) {
        const is_held = error instanceof NotTheirs;
        // signed out meanwhile: once they sign in again
        if (!is_held && !isRetryable(error) && errorStatus(error) !== 401) throw error;
        signed_out ||= !is_held && errorStatus(error) === 401;
        Object.assign(wait, { held: is_held ? error : null, why: is_held ? '' : errorStatus(error) === null ? "QA-Board doesn't answer." : errorMessage(error) });
        waits.add(wait);
        say();
        failed++;
        await pause(delays[Math.min(failed, delays.length) - 1]);
      }
    }
  } finally {
    if (waits.delete(wait)) say();
  }
};
