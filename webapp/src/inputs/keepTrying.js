// What people mark is never lost because the server didn't answer: it stays on the image, and is sent again until it's saved, sooner when
// people ask or the network is back. What's refused (403, 409...) is the caller's to say: sending it again wouldn't help.
import { create } from "zustand";
import { Intent } from "@blueprintjs/core";

import { errorMessage, errorReason, errorStatus, isRetryable } from "../api/http";
import { resetAfterEachTest } from "../testState";
import { toaster } from "../toaster";
import { plural_number } from "../utils/plural";
import { signed_in_as_another } from "./annotations";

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

// the pauses: {what ends one => what forgets it, and never tries again}
const paused = new Map();
export const try_now = () => [...paused.keys()].forEach(go => go());
const pause = delay => new Promise(resolve => {
  const forget = () => {
    clearTimeout(timer);
    paused.delete(go);
    window.removeEventListener('online', go);
  };
  const go = () => {
    forget();
    resolve();
  };
  const timer = setTimeout(go, delay);
  paused.set(go, forget);
  window.addEventListener('online', go);
});

// those that wait: {why} or {held: the NotTheirs}
const waits = new Set();
// how many of them the person who signed in since was told about
let told = 0;
const say = () => {
  const all = [...waits], held = all.filter(wait => wait.held), others = all.filter(wait => !wait.held);
  useUnsavedStore.setState({ waiting: others.length, why: others.at(-1)?.why ?? '', held: held.length });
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
resetAfterEachTest(() => {
  paused.forEach(forget => forget());
  waits.clear();
  told = 0;
});

// The server takes it for nobody's, or someone else's
const is_not_as_them = error => errorStatus(error) === 401 || errorReason(error) === signed_in_as_another;

// `task`: it may be done twice, when only the answer of a try got lost
// `ready(ask)`: before each try, throws when it can't be sent, e.g. NotTheirs. `ask`: the server said that they aren't signed in
export const keep_trying = async (task, ready) => {
  const wait = {};
  let failed = 0, ask = false;
  try {
    for (;;) {
      try {
        await ready?.(ask);
        ask = false;
        return await task();
      } catch (error) {
        const is_held = error instanceof NotTheirs;
        // not signed in anymore: once they are again
        if (!is_held && !isRetryable(error) && !is_not_as_them(error)) throw error;
        ask ||= !is_held && is_not_as_them(error);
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
