// Why a file named in a viewer's options, e.g. its `path_groundtruth`, isn't drawn (namedFiles.js, useOptionFile): it
// says which file we looked for. Nothing when it's there. `what`: "ground truth"... `error`: of its download, if any
import { errorStatus } from "../api/http";
import { refusal } from "./namedFiles";
import { ViewerError } from "./ViewerStates";

export const NamedFileNote = ({ what, file, error }) => {
  const missing = file.missing ?? (error && refusal(file, errorStatus(error)));
  if (missing) return <div className="bp6-text-muted" style={{ fontSize: 12 }}>No {what}. {missing}</div>;
  return error ? <ViewerError path={file.path} error={error}/> : null;
};
