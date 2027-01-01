// The first time: what collections are for, in three steps
import { Button, Classes } from "@blueprintjs/core";

import styles from "./page.module.css";

const Step = ({ number, title, children }) => <div className={styles.step}>
  <span className={styles.step_number}>{number}</span>
  <div><strong>{title}</strong><div className={Classes.TEXT_MUTED}>{children}</div></div>
</div>;

export const HowItWorks = ({ onDismiss }) => <section className={styles.guide} aria-label="How collections work">
  <Step number={1} title="Find">Search, or pick a folder. Press <kbd className={Classes.KEY}>/</kbd> to search. Click an input to see it full size, and mark something in it.</Step>
  <Step number={2} title="Select">Tick the corner of each, with <kbd className={Classes.KEY}>Shift</kbd> for all those in between. Then, under <strong>Collection</strong>, save them as one.</Step>
  <Step number={3} title="Use it">One line in a batch file, one call in Python: everyone runs on the same inputs.</Step>
  <Button variant="minimal" icon="cross" aria-label="Hide how collections work" onClick={onDismiss} style={{ alignSelf: 'flex-start', marginLeft: 'auto' }}/>
</section>;
