// What people wrote to describe something, read: descriptions are plain text, where people write Markdown out of habit. Bold, italics, code, titles, lists
// and links show as such, the rest as it is. No HTML is made from it: these are React elements, and links only go to web pages.
// On one line, use without_marks (annotationsPage/Tile.jsx).
import { Fragment } from "react";

const url = String.raw`https?:\/\/[^\s<>"]+`;
const marks = new RegExp([
  String.raw`\[(?<text>[^\]\n]+)\]\((?<to>https?:\/\/[^)\s]+)\)`,
  String.raw`(?<link>${url}[^\s<>".,;:!?)\]])`,
  String.raw`(?<!\x60)\x60(?<code>[^\x60\n]+)\x60(?!\x60)`,
  String.raw`(?<![\w*])\*\*(?<strong>\S(?:[^*\n]*[^\s*])?)\*\*(?![\w*])`,
  String.raw`(?<![\w*_])(?<mark>[*_])(?<em>[^\s*_](?:[^*_\n]*[^\s*_])?)\k<mark>(?![\w*_])`,
].join('|'), 'g');

const Line = ({ text }) => {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(marks)) {
    const { text: words, to, link, code, strong, em } = match.groups;
    parts.push(text.slice(last, match.index));
    last = match.index + match[0].length;
    parts.push(to || link ? <a href={to ?? link} target="_blank" rel="noopener noreferrer nofollow">{words ?? link}</a>
      : code ? <code>{code}</code> : strong ? <strong>{strong}</strong> : <em>{em}</em>);
  }
  parts.push(text.slice(last));
  // oxlint-disable-next-line react/no-array-index-key -- the text's own order
  return parts.map((part, i) => <Fragment key={i}>{part}</Fragment>);
};

// Its container keeps the lines (white-space: pre-line)
export const Described = ({ text }) => text.split('\n').map((line, i) => {
  const title = /^#{1,6}\s+(.+)$/.exec(line);
  // oxlint-disable-next-line react/no-array-index-key -- the text's own order
  return <Fragment key={i}>{i > 0 && '\n'}{title ? <strong><Line text={title[1]}/></strong> : <Line text={line.replace(/^(\s*)[-*+]\s+/, '$1• ')}/>}</Fragment>;
});
