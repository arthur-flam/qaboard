// What the viewer shows of the input's file, and the frame its annotations are in: the size of the image, whether it's the file itself or the
// server's preview of it, the length of what plays, the lines of a text. The viewers say it once they know.
import { useEffect, useState } from "react";

import { thumbnail_url } from "./api";
import { input_size, same_aspect } from "./annotations";

// The frame annotations are drawn and edited in: the input's own pixels, as shown (EXIF applied).
// - `known`: the input's size the server recorded (it decoded it, or read its header), else null
// - `shown`: the size of the image the viewer shows, `preview`: whether it's the server's preview (1024 px at most)
//   rather than the file itself (null: not known yet), `rendered`: whether an image server made it from a format only it
//   reads, like a raw. It may be smaller, e.g. a pixel per color filter pattern, turned or cropped
// {size, problem}: `size` the input's ({width, height}), null when unknown: then nothing is drawn or moved, and
// `problem` says why. The preview's pixels are never taken for the input's: rectangles would be saved in the wrong frame.
export const annotation_frame = ({ known, shown, preview, rendered = false }) => {
  if (known) {
    if (preview && shown && !same_aspect(shown, known))
      return { size: null, problem: `The preview (${shown.width}×${shown.height}) isn't shaped like the input (${known.width}×${known.height}): regions can't be placed on it.` };
    if (rendered && shown && !same_aspect(shown, known))
      return { size: null, problem: `The image server shows ${shown.width}×${shown.height}, which isn't shaped like the input (${known.width}×${known.height}): regions can't be placed on it.` };
    return { size: known, problem: null };
  }
  // the file itself, or all we know of it: its size is the input's
  if (preview === false && shown) return { size: shown, problem: null };
  if (preview) return { size: null, problem: "The input's size isn't known yet (the server records it when it decodes the file): annotations can't be drawn on its preview." };
  return { size: null, problem: null };
};

const unknown_picture = { preview: null, rendered: false, nothing: false };

// `media`: what the file should be, by its name. `is_folder`: it's a folder. `store`: useInputAnnotations'. `can_write`: whether they have a set to write in
export const useShownFile = ({ project, input, media: expected, is_folder, store, can_write }) => {
  // the image the viewer shows: its size, and whether it's the server's preview or an image server's (InputPicture says it)
  const [image_size, setImageSize] = useState(null);
  const [{ preview, rendered, nothing }, setPicture] = useState(unknown_picture);
  // of a sound or a video: {duration, snap(time), frameAt(time)}, of a text: {lines, truncated, offset, total}
  const [playing, setPlaying] = useState(null);
  const [shown, setShown] = useState(input?.id);
  if (shown !== input?.id) {
    setShown(input?.id);
    setImageSize(null);
    setPicture(unknown_picture);
    setPlaying(null);
  }
  // a format that neither browsers nor the server show: nothing to draw on
  const media = expected === 'image' && nothing ? 'other' : expected;
  const known = store.image_size ?? input_size(input);
  // the input's pixels, or null when they're unknown (on a preview)
  // sounds have no frame; a video's is the one it plays in, which the viewer knows
  const frame = annotation_frame({ known, shown: image_size, preview: media === 'image' ? preview : null, rendered: media === 'image' && rendered });

  // The server learns the size of a file browsers can't decode (a raw, a TIFF) when it makes the preview: often after
  // it said it doesn't know it, as both are asked for together. Asked again once the image shows.
  const { refetch, isPending } = store;
  const learns_size = !!input && media === 'image' && (preview === true || rendered) && !!image_size && !isPending && !known && can_write;
  const preview_url = learns_size ? thumbnail_url(project, input, 1024) : null;
  useEffect(() => {
    if (!preview_url) return undefined;
    let alive = true;
    (async () => {
      const { data } = await refetch();
      if (!alive || data?.image_width) return;
      // the preview came from the browser's cache, from before the server recorded sizes: the server looks at the file
      await fetch(preview_url, { cache: 'no-cache' });
      if (alive) await refetch();
    })().catch(() => {});  // the panel says that the size isn't known
    return () => { alive = false; };
    // oxlint-disable-next-line react/exhaustive-deps -- once per preview shown
  }, [preview_url]);

  return {
    // 'image', 'video', 'audio', 'text', or 'other': no regions
    media,
    // what the input is called
    noun: is_folder ? 'folder' : 'file',
    // {size, problem}: the input's size, that annotations are in, null when it's unknown, and why
    frame,
    // the size of the image shown, and what it is
    image_size,
    preview,
    rendered,
    playing,
    // of a text, once it's shown: {lines, truncated, offset, total}
    text: media === 'text' ? playing : null,
    // {start, end}: in the file, on its frames
    fit_time: times => fit_time(playing, times),
    // what the viewers say of it
    setPicture,
    setImageSize,
    setPlaying,
  };
};

// A time in the file, on its frames
export const fit_time = (playing, { start, end }) => {
  if (!playing) return { start, end };
  const fit = time => playing.snap(Math.max(0, Math.min(time, playing.duration)));
  return { start: fit(start), end: fit(end) };
};
