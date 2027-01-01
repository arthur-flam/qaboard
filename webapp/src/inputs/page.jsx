// What the pages of inputs, of collections and of annotations have in common. Apart from them: each page's code loads alone
import { AnchorButton, Button, Classes, Intent, Tag, Tooltip } from "@blueprintjs/core";

import { NOTHING_TO_MARK } from "./annotations";
import { plural_number } from "../utils/plural";
import styles from "./page.module.css";

// Not a `main`: App.jsx has the project pages' only one
export const Page = ({ className, ...props }) => <div className={[styles.page, className].filter(Boolean).join(' ')} {...props}/>;
export const Lede = ({ children }) => <p className={`${styles.lede} ${Classes.TEXT_MUTED}`}>{children}</p>;

// A word that does something where people are
/** @param {Record<string, any>} props */
export const Word = ({ className, ...props }) => <button type="button" className={[styles.word, className].filter(Boolean).join(' ')} {...props}/>;

// For the keyboard: past the filters, to the tiles. `onSkip`: focuses them
export const SkipTo = ({ what, onSkip }) => <Button size="small" className={styles.skip} text={`Skip to the ${what}`} onClick={onSkip}/>;

// Saving collections needs the collections.write permission: developers and owners of the project
export const who_can_write = project => `Only developers and owners of ${project} can change its shared collections: ask an owner of the project for the developer role.`;
export const who_can_create = 'Sign in to save collections.';
// A button that needs it: disabled with a tooltip that says who can. AnchorButton: disabled Buttons don't show tooltips.
export const WriteButton = ({ allowed, who, ...props }) => allowed
  ? <Button {...props}/>
  : <Tooltip content={who} placement="top"><AnchorButton {...props} onClick={undefined} disabled/></Tooltip>;

// Someone looked at it, found nothing and said nothing else: shown apart, at a glance
export const annotations_badge = input => input?.annotations > 0
  ? input.annotations === 1 && input.whole_labels?.length === 1 && input.whole_labels[0] === NOTHING_TO_MARK ? <Tag round intent={Intent.SUCCESS} icon="tick" aria-label="Nothing to mark" title="Someone looked at it, and found nothing to mark"/>
  : <Tag round intent={Intent.PRIMARY} icon="draw" title={`${plural_number(input.annotations, 'annotation')} in the sets shown`}>{input.annotations.toLocaleString('en')}</Tag>
  : null;
// Those of a tile, some of them null
export const Badges = ({ of }) => <span className={styles.badges}>{of.filter(Boolean).map((badge, i) => <span key={i}>{badge}</span>)}</span>;
export const has_badges = of => of.some(Boolean);
