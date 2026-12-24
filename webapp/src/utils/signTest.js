// "4 better, 3 worse": is it more than chance? The exact two-sided sign test: if a change made no difference, each test that
// moved would be as likely to get better as worse, like coin tosses. Tests that didn't move say nothing: they are left out,
// so results that are all the same are never called chance. The same test as sign_test in qaboard/evidence_base.py.

// How often coin tosses split at least this unevenly, from 0 to 1. null when nothing moved
export const sign_test = (better, worse) => {
  const n = better + worse;
  if (!(n > 0)) return null;
  const k = Math.min(better, worse);
  // the binomial's tail, from its largest term. In logs: 2^-n is 0 for thousands of tests
  let log_term = -n * Math.LN2;
  for (let i = 1; i <= k; i++) log_term += Math.log((n - k + i) / i);
  let term = Math.exp(log_term), tail = 0;
  for (let i = k; i >= 0 && term > 0; i--) {
    tail += term;
    term *= i / (n - i + 1);
  }
  return Math.min(1, 2 * tail);
};

// Whether to say that a split could be chance. A single test that moved isn't a split.
export const could_be_chance = (better, worse) => better + worse > 1 && sign_test(better, worse) >= 0.05;
