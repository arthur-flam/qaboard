// The viewer of inputs. Its code is downloaded once the page shows its inputs (preload.js), or when one is opened: pages don't wait for it
import { Suspense, lazy } from "react";
import { Classes, Spinner } from "@blueprintjs/core";

import { loadInputViewer } from "./preload";
import styles from "./LazyViewer.module.css";

const Viewer = lazy(() => loadInputViewer().then(module => ({ default: module.InputViewer })));

const loading = <div className={`${styles.loading} ${Classes.DARK}`}><Spinner aria-label="Loading the viewer"/></div>;
export const InputViewer = props => <Suspense fallback={loading}><Viewer {...props}/></Suspense>;
