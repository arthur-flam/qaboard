// A snippet to read or copy, highlighted: <CodeBlock language="python" code={...}/>. Its text is `code`, unchanged.
// Languages: python, yaml, shell (utils/highlight.js); colors: --qa-code-* in App.css, for both themes.
import { Classes } from "@blueprintjs/core";

import { highlight } from "../utils/highlight";


export const HighlightedCode = ({ code, language }) => highlight(code, language).map(({ type, text }, i) => type
  ? <span key={i} className={`qa-code-${type}`}>{text}</span>
  : text);

// Long lines scroll: with the keyboard too, unless they wrap (`style`)
export const CodeBlock = ({ code, language, className, 'aria-label': label = 'Code', ...props }) => <pre
  className={className ? `${Classes.CODE_BLOCK} ${className}` : Classes.CODE_BLOCK}
  {...props.style?.whiteSpace === 'pre-wrap' ? {} : { tabIndex: 0, role: 'group', 'aria-label': label }} {...props}
>
  <HighlightedCode code={code} language={language}/>
</pre>;

export default CodeBlock;
