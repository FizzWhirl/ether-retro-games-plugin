// The parts of a file's name: its last path segment and its extension. Titles are `titles.ts`.

/** A path's last segment, after either slash: a ZIP made on Windows may use the other one. */
export function baseOf(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

/** A file name's part before its extension, and the extension as written, without the dot. `.hidden` has none. */
export function splitExtension(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? { stem: name, extension: "" } : { stem: name.slice(0, dot), extension: name.slice(dot + 1) };
}

/** A file name's extension, lower-cased, without the dot; "" when it has none. */
export function extensionOf(name: string): string {
  return splitExtension(name).extension.toLowerCase();
}

/** The extension as a new name takes it: as written, with its dot; "" when the file has none. */
export function extensionSuffix(path: string): string {
  const { extension } = splitExtension(baseOf(path));
  return extension === "" ? "" : `.${extension}`;
}
