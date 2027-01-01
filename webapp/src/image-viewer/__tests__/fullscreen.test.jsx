/** What goes full screen: the viewer alone, or what's around it. Run with: cd webapp && npx vitest run src/image-viewer/__tests__/fullscreen */
import { useRef } from 'react';
import { act, render, screen } from '@testing-library/react';

import { fullscreenTarget, toggleFullscreen, useFullscreen } from '../fullscreen';

let shown = null;
const change = element => act(() => { shown = element; document.dispatchEvent(new Event('fullscreenchange')); });
beforeEach(() => {
  shown = null;
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => shown });
  document.exitFullscreen = vi.fn();
  Element.prototype.requestFullscreen = vi.fn(async () => {});
});
afterEach(() => {
  delete document.fullscreenElement;
  delete document.exitFullscreen;
  delete Element.prototype.requestFullscreen;
});

const Viewer = ({ name }) => {
  const root = useRef(null);
  return <div ref={root} data-testid={name}>{useFullscreen(root) ? 'full' : 'not'}</div>;
};

test('alone: the viewer itself', () => {
  render(<><Viewer name="a"/><Viewer name="b"/></>);
  const a = screen.getByTestId('a');
  expect(fullscreenTarget(a)).toBe(a);
  toggleFullscreen(a);
  expect(Element.prototype.requestFullscreen.mock.contexts).toEqual([a]);
  change(a);
  expect([a.textContent, screen.getByTestId('b').textContent]).toEqual(['full', 'not']);
  toggleFullscreen(a);
  expect(document.exitFullscreen).toHaveBeenCalledOnce();
});

test('in a holder: the holder, for the viewer after it too', () => {
  const page = name => <><div data-fullscreen-holder data-testid="holder"><Viewer key={name} name={name}/></div><Viewer name="other"/></>;
  const { rerender } = render(page('a'));
  const holder = screen.getByTestId('holder');
  toggleFullscreen(screen.getByTestId('a'));
  expect(Element.prototype.requestFullscreen.mock.contexts).toEqual([holder]);
  change(holder);
  rerender(page('b'));
  expect([screen.getByTestId('b').textContent, screen.getByTestId('other').textContent]).toEqual(['full', 'not']);
});
