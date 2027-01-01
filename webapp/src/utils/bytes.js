// @ts-check
// The size of a file: "812 B", "3.4 KB", "120.0 MB"
/** @type {(bytes: number) => string} */
export const format_bytes = bytes => bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
