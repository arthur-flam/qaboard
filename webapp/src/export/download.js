// Downloads a file the server makes, e.g. an export's zip (GET /api/v1/exports/zip/<link>): a GET the browser saves,
// like the other files the server makes (the admin pages' CSVs are links), with the session's cookies. In a hidden
// frame, so that an error, which the server answers as JSON instead of the file, shows in the page that asked
// (`onError`) rather than replacing it. Browsers fire no `load` for what they download.
const FRAME_MS = 10 * 60 * 1000;

const error_of = frame => {
  let text;
  try {
    text = frame.contentDocument?.body?.textContent?.trim();
  } catch {
    // a page we can't read: not ours
    return null;
  }
  if (!text) return null;
  try {
    const data = JSON.parse(text);
    return typeof data?.error === 'string' ? data.error : 'The download failed. Export again.';
  } catch {
    return 'The download failed. Export again.';
  }
};

export const download_in_frame = (url, onError) => {
  const frame = document.createElement('iframe');
  frame.style.display = 'none';
  frame.title = 'Download';
  frame.addEventListener('load', () => {
    const error = error_of(frame);
    if (error) onError?.(error);
  });
  frame.src = url;
  document.body.appendChild(frame);
  // downloads go on without it; the request itself ends after a few minutes on the server
  setTimeout(() => frame.remove(), FRAME_MS);
  return frame;
};
