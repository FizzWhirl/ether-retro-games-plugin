// What Retro Games Sources asks of the Marketplace version (ADR-0128): bytes of the Internet Archive's items for members,
// which the Marketplace version gets with the owner's account. The source plugin has no account of its own.
//
// A request is the id of a release of the Marketplace version, which Ether opens for the source plugin and nothing else
// asks for. It is signed with a key that the Marketplace version makes and tells the source plugin alone, so no other
// plugin downloads through the owner's account. It can name a file on the Internet Archive and nothing else.

import { identifierOf } from "../sources/restricted.ts";
import { itemFileUrl } from "../providers/collections.ts";
import { sha1Hex } from "../sources/sha1.ts";
import { utf8Encode } from "../sources/bytes.ts";

export const MEMBERS_PREFIX = "ia.";
/** Ether takes a release id of 512 bytes. */
const MAX_ID_BYTES = 512;
const SIGNATURE = 24;

/** A page or a range of a file, a whole file or one member of a ZIP, or a file's checksum. */
export type MembersRequest =
  | { get: "page"; url: string }
  | { get: "range"; url: string; range: string }
  | { get: "file"; url: string; member?: string }
  | { get: "sum"; url: string };

/** What is said of the bytes beside them: the file's whole size for a range, or its checksum. */
export interface MembersAnswer {
  total?: number;
  sha1?: string;
  size?: number;
  failed?: string;
}

const signature = (key: string, text: string): string => sha1Hex(utf8Encode(`${key}:${sha1Hex(utf8Encode(`${key}:${text}`))}`)).slice(0, SIGNATURE);

const DOWNLOADS = "https://archive.org/download/";

/** The item and path of a download's address, or the address as it is written when they would not give the same one back. */
function shortened(url: string): string {
  const path = url.slice(DOWNLOADS.length);
  try {
    const plain = decodeURIComponent(path);
    return addressOf(plain) === url ? plain : `=${path}`;
  } catch {
    return `=${path}`;
  }
}

function addressOf(short: string): string {
  if (short.startsWith("=")) return `${DOWNLOADS}${short.slice(1)}`;
  const at = short.indexOf("/");
  return at < 0 ? "" : itemFileUrl(short.slice(0, at), short.slice(at + 1));
}

/** The release id of a request; null for an address that is no download from the Internet Archive, or one too long. */
export function membersId(key: string, request: MembersRequest): string | null {
  if (!request.url.startsWith(DOWNLOADS) || identifierOf(request.url) === null) return null;
  const more = request.get === "range" ? request.range : request.get === "file" ? request.member : undefined;
  const text = JSON.stringify([request.get, shortened(request.url), ...(more === undefined ? [] : [more])]);
  const id = `${MEMBERS_PREFIX}${signature(key, text)}.${text}`;
  return utf8Encode(id).length <= MAX_ID_BYTES ? id : null;
}

/** The request a release id is; null for one not signed with `key`. */
export function membersRequest(key: string, id: string): MembersRequest | null {
  const text = id.slice(MEMBERS_PREFIX.length + SIGNATURE + 1);
  if (key === "" || id !== `${MEMBERS_PREFIX}${signature(key, text)}.${text}`) return null;
  const [get, short, more] = JSON.parse(text) as [MembersRequest["get"], string, string?];
  const url = addressOf(short);
  if (identifierOf(url) === null || /\/\.{1,2}(?:\/|$)/.test(url)) return null;
  if (get === "range") return more === undefined ? null : { get, url, range: more };
  return get === "file" && more !== undefined ? { get, url, member: more } : { get, url };
}
