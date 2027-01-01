// What a collection looks like: a mosaic of a few of its inputs, spread over it (`covers`, from the list of collections). Sounds and texts
// show how they look and their names. Only their names when they're alone in a cover, or for a part of them.
import { Classes, Icon } from "@blueprintjs/core";

import { file_kind, file_kinds, input_name, member_key } from "../api";
import { region_icons } from "../icons";
import { region_name } from "../InputGrid";
import { MemberPicture } from "./MemberPicture";
import styles from "./index.module.css";

// of those without a picture
const icon_of = input => {
  const kind = file_kind(input.path);
  return input.region?.type === 'lines' ? region_icons.lines : ['audio', 'text'].includes(kind) ? file_kinds[kind].icon : undefined;
};
const named = input => input.region ? `${input_name(input)} · ${region_name(input.region)}` : input_name(input);

const Named = ({ input }) => <span className={styles.named}><Icon icon={icon_of(input)} size={12} className={Classes.TEXT_MUTED}/><span>{named(input)}</span></span>;

// `small`: in the table, a strip
export const Cover = ({ project, collection, small = false }) => {
  const members = (collection.covers ?? []).map(({ input, region }) => ({ ...input, region: region ?? undefined })).slice(0, small ? 3 : 4);
  if (small) return <span className={styles.strip} aria-hidden="true">
    {members.map(input => <span key={member_key(input)}>{icon_of(input) ? <Icon icon={icon_of(input)} size={12} className={Classes.TEXT_MUTED}/> : <MemberPicture project={project} input={input} about_folder={false} pixels={48}/>}</span>)}
  </span>;
  // (its name is the link's: these pictures say nothing more to screen readers)
  if (members.length > 0 && members.every(icon_of)) return <span className={styles.names} aria-hidden="true">
    {members.map(input => <Named key={member_key(input)} input={input}/>)}
    {collection.size > members.length && <span className={Classes.TEXT_MUTED}>and {(collection.size - members.length).toLocaleString('en')} more</span>}
  </span>;
  return <span className={styles.mosaic} data-count={members.length} aria-hidden="true">
    {members.map(input => <span key={member_key(input)}>
      {icon_of(input) && input.region
        ? <Named input={input}/>
        : <MemberPicture project={project} input={input} about_folder={false} pixels={150} placeholder={icon_of(input) && <Named input={input}/>}/>}
      {icon_of(input) && !input.region && <span className={styles.named_over}>{named(input)}</span>}
    </span>)}
    {members.length === 0 && !!collection.covers && <span className={Classes.TEXT_MUTED}>Empty</span>}
  </span>;
};
