// Brings a row of the viewer's panel in view, in a long list. Only the panel and the lists in it scroll: on small screens it's under the
// picture, and people are drawing there.
export const scrollInPanel = row => {
  const panel = row?.closest('.qa-viewer-aside');
  for (let box = panel && row.parentElement; box; box = box === panel ? null : box.parentElement) {
    if (box.scrollHeight <= box.clientHeight + 1 || !/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
    const { top, bottom } = row.getBoundingClientRect(), seen = box.getBoundingClientRect();
    if (top < seen.top) box.scrollTop -= seen.top - top;
    else if (bottom > seen.bottom) box.scrollTop += bottom - seen.bottom;
  }
};
