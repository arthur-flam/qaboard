// The picture of a collection's member: its input, or its region. A box is what its run gets, cut out of the image (or of the video). An outline,
// a point, the time of a sound and lines of a text show where they are
import { TileThumbnail } from "../InputGrid";
import { RegionPicture } from "../annotationsPage/RegionPicture";
import { labels_text, region_words } from "../../utils/runArea";
import { type_of } from "../annotations";

export const MemberPicture = ({ project, input, pixels, ...props }) => {
  const region = input?.region;
  const is_cut = type_of(region) === 'bbox' || (type_of(region) === 'interval' && region.w > 0 && region.h > 0);
  if (!region || is_cut) return <TileThumbnail project={project} input={input} {...props}/>;
  return <RegionPicture project={project} input={input} region={region} pixels={pixels} label={`A region of the input: ${[labels_text(region.annotation), region_words(region)].filter(Boolean).join(': ')}`}/>;
};
