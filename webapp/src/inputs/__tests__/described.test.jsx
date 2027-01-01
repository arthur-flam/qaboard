/** Run with: cd webapp && npx vitest run src/inputs/__tests__/described */
import { render } from '@testing-library/react';

import { Described } from '../Described';

const html = text => render(<Described text={text}/>).container.innerHTML;

test('what Markdown marks shows as such', () => {
  expect(html('They paid **twice**, *again*: `x_y_z`')).toBe('They paid <strong>twice</strong>, <em>again</em>: <code>x_y_z</code>');
  expect(html('# Why\n- one\n- two')).toBe('<strong>Why</strong>\n• one\n• two');
});

test('links: to web pages only', () => {
  expect(html('See [the ticket](https://example.com/1), or https://example.com/2.')).toBe(
    'See <a href="https://example.com/1" target="_blank" rel="noopener noreferrer nofollow">the ticket</a>, or <a href="https://example.com/2" target="_blank" rel="noopener noreferrer nofollow">https://example.com/2</a>.');
  expect(html('[x](javascript:alert(1))')).toBe('[x](javascript:alert(1))');
});

test('the rest as it is, never as HTML', () => {
  for (const text of ['snake_case_name and a__b', '2 * 3 * 4', 'gain -5', 'a[0] (first)', '5 ** 2']) expect(html(text)).toBe(text);
  expect(html('<img src=x onerror=alert(1)>')).toBe('&lt;img src=x onerror=alert(1)&gt;');
});
