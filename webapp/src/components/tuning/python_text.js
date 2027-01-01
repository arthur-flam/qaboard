// How Python writes values in its messages, and the names it finds close: the checks of an automated tuning say the same thing here,
// in `qa optimize` and on the server (tests/fixtures/tuning-config.json), and the form shows once what the server says too.

const repr = value => {
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'string') return value.includes("'") && !value.includes('"') ? `"${value}"` : `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  if (Array.isArray(value)) return `[${value.map(repr).join(', ')}]`;
  if (typeof value === 'object') return `{${Object.entries(value).map(([k, v]) => `${repr(k)}: ${repr(v)}`).join(', ')}}`;
  return String(value);
};

/** str(value), for what YAML can give. (1.0 is 1 in JavaScript) */
export const py = value => typeof value === 'string' ? value : repr(value);

/** f"{value:g}": 6 digits */
export const g = value => {
  if (!Number.isFinite(value)) return String(value);
  if (value === 0) return '0';
  const [digits, exponent] = value.toExponential(5).split('e');
  const e = Number(exponent);
  if (e >= -4 && e < 6) return String(Number(value.toPrecision(6)));
  return `${Number(digits)}e${e < 0 ? '-' : '+'}${String(Math.abs(e)).padStart(2, '0')}`;
};

// difflib.SequenceMatcher's: how many characters two texts share, in order, from their longest common parts
const shared = (a, b) => {
  let size = 0, at_a = 0, at_b = 0;
  let lengths = [];
  for (let i = 0; i < a.length; i++) {
    const next = [];
    for (let j = 0; j < b.length; j++)
      if (a[i] === b[j]) {
        next[j] = (lengths[j - 1] ?? 0) + 1;
        if (next[j] > size) {
          size = next[j];
          at_a = i - size + 1;
          at_b = j - size + 1;
        }
      }
    lengths = next;
  }
  if (!size) return 0;
  return size + shared(a.slice(0, at_a), b.slice(0, at_b)) + shared(a.slice(at_a + size), b.slice(at_b + size));
};

/** difflib.get_close_matches(name, known, 1): the closest one, or undefined when none looks like it */
export const close_match = (name, known) => {
  let best, best_ratio = 0;
  for (const other of known) {
    // (at most the shorter one's characters are shared: lists of parameters have thousands of names)
    const most = 2 * Math.min(other.length, name.length) / (other.length + name.length);
    if (!(most >= 0.6 && most >= best_ratio)) continue;
    const ratio = 2 * shared(other, name) / (other.length + name.length);
    if (ratio >= 0.6 && (ratio > best_ratio || (ratio === best_ratio && other > best))) {
      best = other;
      best_ratio = ratio;
    }
  }
  return best;
};

export const unknown_field = (at, name, known) => {
  const close = close_match(String(name), known);
  return `${at} has an unknown setting, \`${name}\`. ${close ? `Did you mean \`${close}\`?` : `Expected: ${known.join(', ')}.`}`;
};
