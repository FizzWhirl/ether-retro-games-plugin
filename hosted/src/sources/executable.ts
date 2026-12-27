// The sources Ether refuses to open as executables (since v0.4.2-beta.1; read at v0.4.2, `651eb9587`).
//
// Ether's kind resolver drops a playable source whose names read as an executable before it is ranked,
// saved or opened (`KindResolver.executableKindSource`, `internal/plugins/adapters/kindresolver.go:4855`,
// called at :540, :1082, :3390 and :4321), and answers such an open `ErrNotMediaFile`. The names are
// those of the release `playableSourceRelease` (:4918) builds, judged by `releaseparse.HasExecutableName`
// (`internal/releaseparse/nonvideo.go:45`): its title by `releasename.IsExecutable`
// (`internal/releasename/executable.go:26`, where a `.com`, `.js` or `.jar` counts only after a media
// extension, :35-37) and its files by `IsExecutableFile` (:45). Volume and password tags may follow the
// extension (`executableTail`, :12-15).
//
// - Any source but a `release`: the label is the title; the file is its `container.member`, else its
//   URL's path (:4949-4978).
// - A `release` (`releaseFromSource`, :4789, over `releaseFromHint`, :4574): the title is the
//   candidate's `title`, else the label (:4602, :4662, :4799); the files are `file` or `fileHint`
//   (:4924), `file` else the candidate's `file` (:4578-4582), and, unless the MIME is `video/*`, the
//   member: `fileHint` when there is a container but no `file`, else `container.member`, and
//   `fileHint` with no container (:4808-4843). A `release` with no hint is read as any other source.
//
// Several platforms' games are such files (DOS and Windows `.exe`, `.com`, `.bat`, `.msi`; J2ME `.jar`;
// Enterprise `.com`; `platforms.ts`). There is no opt-out for a plugin. Only a source with no file
// name of its own passes: a `download` of the plugin's verified blob (`blobRef`), labelled by its
// evidence. So a play drops what Ether would refuse, and leaves such a game to the job's download
// (`play.ts`).

import type { PlayableSource } from "./verify.ts";

const EXTENSIONS = "exe|scr|bat|cmd|com|msi|lnk|vbs|js|jar|apk|ps1|pif|hta";
/** A volume or repair tag Ether reads after the extension (`volumeTag`). */
const VOLUME = String.raw`(?:par2?|vol(?:ume)?[ ._-]*\d+(?:[+-]\d+)?|part[ ._-]*\d+|\d{3,4})`;
/** A password tag Ether reads after the extension, bare or bracketed. */
const PASSWORD =
  String.raw`[ ._\t-]+(?:password(?:[ ._-]*protected|ed)?|pass|pwd)(?:\s*[:=]\s*\S+)?` +
  String.raw`|\s*(?:\{\{[^{}]+\}\}|\((?:password(?:ed)?|pass|pwd)\b[^()]*\)|\[(?:password(?:ed)?|pass|pwd)\b[^\[\]]*\])`;
/** `executableTail`. */
const TAIL = new RegExp(String.raw`\.(${EXTENSIONS})(?:[ ._\t-]+${VOLUME}|\s*\((?:${VOLUME}|\d+/\d+)\)|${PASSWORD})*$`, "i");
/** `mediaExtension`: what a title's `.com`, `.js` or `.jar` must follow to count. */
const MEDIA =
  /\.(?:mkv|mp4|m4v|avi|mov|wmv|ts|m2ts|mts|webm|mpg|mpeg|vob|divx|flv|ogm|asf|3gp|iso|rar|zip|7z|flac|mp3|m4a|m4b|aac|ogg|opus|wav|epub|mobi|azw3|cbz|cbr|pdf)$/i;
const BRACKET = /\s*\[[^\]]{1,24}\]\s*$/;
const YENC = /\s*(?:-\s*)?yenc\b.*$/i;

/** `releasename.TrimFileDecorations` then the trim `IsExecutable*` apply. */
function trimmed(name: string): string {
  let out = name.trim().replace(YENC, "").trim().replace(/^["']+|["']+$/g, "");
  for (;;) {
    if (!BRACKET.test(out)) break;
    const next = out.replace(BRACKET, "").trim();
    if (next === "" || next === out) break;
    out = next.replace(/^["']+|["']+$/g, "");
  }
  return out.trim().replace(/[ ._\t-]+$/, "");
}

/** Whether Ether reads a file name as an executable (`IsExecutableFile`). */
export function executableFile(name: string): boolean {
  return name.includes(".") && TAIL.test(trimmed(name));
}

/** Whether Ether reads a title or label as naming an executable (`IsExecutable`). */
export function executableTitle(name: string): boolean {
  if (!name.includes(".")) return false;
  const text = trimmed(name);
  const match = TAIL.exec(text);
  if (match === null) return false;
  return !["com", "js", "jar"].includes(match[1]!.toLowerCase()) || MEDIA.test(text.slice(0, match.index));
}

/** The path of a URL, decoded as Go's `url.URL.Path` is; "" when it does not parse. */
function urlPath(url: string): string {
  const path = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)/i.exec(url)?.[1] ?? "";
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** The title and the file names of the release Ether builds from a source (`playableSourceRelease`). */
function releaseNames(source: PlayableSource): { title: string | undefined; files: Array<string | undefined> } {
  const release = source.release;
  // `releaseFromHint` fails on a negative index, and Ether then reads the source as any other.
  if (source.pattern !== "release" || release === undefined || (release.fileIndex ?? 0) < 0) {
    return { title: source.label, files: [source.container?.member ?? (source.url !== undefined ? urlPath(source.url) : undefined)] };
  }
  const file = release.file?.trim() ?? "";
  const hint = release.fileHint?.trim() ?? "";
  const video = source.mime.split(";")[0]!.trim().toLowerCase().startsWith("video/");
  const member = video ? undefined : source.container === undefined || (file === "" && hint !== "") ? hint : source.container.member;
  return {
    title: release.candidate?.title || source.label,
    files: [file || hint, file || release.candidate?.file, member],
  };
}

/** Whether Ether would refuse to open this source as an executable (`HasExecutableName`). */
export function refusedAsExecutable(source: PlayableSource): boolean {
  const { title, files } = releaseNames(source);
  return (title !== undefined && executableTitle(title)) || files.some((name) => name !== undefined && executableFile(name));
}
