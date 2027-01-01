// @ts-check
// Descriptions are plain text, where people write Markdown out of habit: without its marks, one line has more of what they say
/** @type {(text: string) => string} */
export const without_marks = text => text
  .replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, '$1')
  .replace(/^\s*(?:#{1,6}|>|[-*+])\s+/gm, '')
  .replace(/(\*\*|__|~~|`)(?=\S)(.+?)(?<=\S)\1/g, '$2')
  .replace(/(?<![\w*_])([*_])(?=[^\s*_])([^*_\n]+)(?<=\S)\1(?![\w*_])/g, '$2');
