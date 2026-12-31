import { digit_of, is_over, kept_words } from '../waitingKeys';
import { suggest } from '../labelKeys';

const key = (key, more) => ({ key, ...more });

test('the digit of a key, and whether Shift adds a label', () => {
  expect(digit_of(key('2'))).toEqual({ digit: 2, add: false });
  expect(digit_of(key('@', { code: 'Digit2', shiftKey: true }))).toEqual({ digit: 2, add: true });
  // AZERTY: Shift writes the digit
  expect(digit_of(key('2', { code: 'Digit2', shiftKey: true }))).toEqual({ digit: 2, add: false });
  expect(digit_of(key('é', { code: 'Digit2' }))).toBe(null);
  expect(digit_of(key('2', { ctrlKey: true }))).toBe(null);
  expect(digit_of(key('0'))).toBe(null);
});

test("keys in what's over the viewer aren't its own", () => {
  document.body.innerHTML = '<div role="dialog" id="viewer"><p id="in"></p></div><div class="bp6-popover"><p id="over"></p></div>';
  const [viewer, inside, over] = ['viewer', 'in', 'over'].map(id => document.getElementById(id));
  expect(is_over({ target: inside }, viewer)).toBe(false);
  expect(is_over({ target: document.body }, viewer)).toBe(false);
  expect(is_over({ target: over }, viewer)).toBe(true);
});

test('what waits, in words', () => {
  expect(kept_words([{ kind: 'digit', key: 'Shift+2' }, { kind: 'go', key: 'ArrowRight' }, { kind: 'label', key: 'T', text: 'dark' }])).toBe('Shift+2 → T dark');
});

test("suggested: the last used, the set's own in their order, then those used in it", () => {
  const labels = suggest('', { declared: ['ok', 'broken'], keys: ['ok', 'broken'], recent: ['broken'], known: [{ label: 'old', count: 3 }] }).options.map(({ label }) => label);
  expect(labels).toEqual(['broken', 'ok', 'old']);
});
