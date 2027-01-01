// The checkbox over a tile of a grid (useTileGrid.js): what selects it, as a click on the tile opens it. `pick(event)`
import { Checkbox } from "@blueprintjs/core";

import styles from "./tiles.module.css";

export const TilePick = ({ checked, label, pick }) =>
  // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- its clicks don't open the tile: the checkbox inside is the control
  <span className={styles.pick} onClick={event => event.stopPropagation()}>
    <Checkbox checked={checked} aria-label={label} tabIndex={-1} onChange={pick}/>
  </span>;
