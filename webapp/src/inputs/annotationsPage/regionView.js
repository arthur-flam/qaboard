// Which part of an image shows a region: with some of what's around it, in a frame of a given shape (RegionPicture.jsx).
import { has_box, has_place } from "../annotations";
import { is_browser_image, input_file_url, thumbnail_url } from "../api";

// around a region, on each side: a share of its size
const margin = 0.18;
// a small region shows with this share of the image around it at least: a few pixels alone say nothing
const min_share = 0.06;
const min_pixels = 24;
// what's around a point is all there is to see
const min_share_point = 0.2;

// {x, y, w, h}, in the image's pixels. `size`: the image's, {width, height}. `aspect`: the frame's width / height
export const region_view = (region, size, aspect = 4 / 3) => {
  if (!size?.width || !size?.height || !has_place(region)) return null;
  const { width, height } = size;
  const w = region.w ?? 0, h = region.h ?? 0;
  const least = Math.max(min_pixels, (w || h ? min_share : min_share_point) * Math.max(width, height));
  let view_w = Math.max(w * (1 + 2 * margin), least), view_h = Math.max(h * (1 + 2 * margin), least / aspect);
  if (view_w / view_h < aspect) view_w = view_h * aspect;
  else view_h = view_w / aspect;
  // inside the image when it fits, else centered on what doesn't
  const place = (start, length, view, all) => view >= all ? (all - view) / 2 : Math.min(Math.max(0, start + length / 2 - view / 2), all - view);
  return { x: place(region.x, w, view_w, width), y: place(region.y, h, view_h, height), w: view_w, h: view_h };
};

const thumbnail_sizes = [256, 512, 1024];
// files browsers can hold many of at once. Only the formats that compress photos: a PNG of that many pixels is several MB, for each tile, and the list
// doesn't say how big files are
const max_file_pixels = 2.5e6;
const is_light = path => /\.(jpe?g|webp|avif)$/i.test(path ?? '');
// The picture to cut the region out of: a preview with enough pixels for the frame, `pixels` wide on the screen, or the file when no preview has
export const picture_for = (project, input, view, size, pixels) => {
  const longest = Math.max(size.width, size.height);
  const needed = Math.min(longest, pixels * longest / view.w);
  const enough = thumbnail_sizes.find(candidate => candidate >= needed * 0.8);
  if (enough) return thumbnail_url(project, input, enough);
  return is_light(input?.path) && is_browser_image(input?.path) && size.width * size.height <= max_file_pixels ? input_file_url(project, input) : thumbnail_url(project, input, 1024);
};

// The size of the image that the region's pixels are of
export const image_size = (region, input) => {
  const width = region?.image_width ?? input?.image_width, height = region?.image_height ?? input?.image_height;
  return width && height ? { width, height } : null;
};
export const is_drawn = region => has_box(region) || has_place(region);
