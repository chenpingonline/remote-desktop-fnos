// Clipboard, transfer drive and station must accept the same individual file.
export const fileLimit = 2 * 1024 ** 3;

export function hasFiles(data: DataTransfer) {
  return data.types.includes("Files") || data.files.length > 0 ||
    Array.from(data.items).some(item => item.kind === "file");
}

// Read synchronously while the paste/drop event still grants file access.
// Finder may also advertise the file name as plain text.
export function localFiles(data: DataTransfer) {
  const items = Array.from(data.items).filter(item => item.kind === "file");
  const entries = items.map(item => item.webkitGetAsEntry?.());
  const hasDirectory = entries.some(entry => entry?.isDirectory);
  const files = data.files.length ? Array.from(data.files) :
    items.map(item => item.getAsFile()).filter((file): file is File => file !== null);
  return { files, entries, hasDirectory };
}
