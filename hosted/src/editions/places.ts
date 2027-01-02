// The places a source plugin names for one file (`Place`, ADR-0128), as an index to look the file up in: the library then
// streams, downloads and checks it as the full plugin does what its own index holds.

import type { FileIndex, Part } from "../intake/resolve.ts";
import { itemFileUrl } from "../providers/collections.ts";
import type { Host } from "../host.ts";
import { sha1sOf } from "../intake/source-plugins.ts";
import { noteUnfetched, passedBy } from "../sources/remote-streams.ts";
import type { Place } from "./stock.ts";

const urlOf = ({ identifier, name }: Place): string => itemFileUrl(identifier, name);

/** The places to look in by turns: all but the game's archives with its first archive, then each other archive alone. */
export function eachArchive(places: readonly Place[]): Place[][] {
  const isArchive = ({ how }: Place): boolean => how === "a" || how === "t";
  const [first, ...others] = places.filter(isArchive);
  if (places.length === 0) return [];
  return [[...places.filter((place) => !isArchive(place)), ...(first === undefined ? [] : [first])], ...others.map((archive) => [archive])];
}

type Digests = Pick<Part, "sha1" | "crc32">;
/** What a file's passed places are kept under. Without a CRC-32 as well, a play and its job would wait for each other for ever. */
const passKey = ({ sha1, crc32 }: Digests): string => sha1 || crc32;

/** The places not passed by for this file: one that a job could not get it from is left alone for a while. */
export async function livePlaces(host: Host, places: readonly Place[], digests: Digests): Promise<Place[]> {
  const live: Place[] = [];
  for (const place of places) if ((await passedBy(host.kv, passKey(digests), urlOf(place))) === null) live.push(place);
  return live;
}

/** A job could not get the file from these: each waits longer after every failure, unless the job already said why. */
export async function passPlaces(host: Host, places: readonly Place[], digests: Digests, why: string): Promise<void> {
  for (const place of await livePlaces(host, places, digests)) await noteUnfetched(host.kv, passKey(digests), urlOf(place), new Error(why));
}

export function placesIndex(places: readonly Place[], part: Pick<Part, "sha1" | "alt">, published: NonNullable<FileIndex["published"]> = async () => false): FileIndex {
  const of = (hows: string): Place[] => places.filter(({ how }) => hows.includes(how));
  return {
    readiness: async () => "complete",
    lookupDigest: async (_slug, sha1) => {
      const file = of("f").find(({ nth = 0 }) => sha1sOf(part)[nth]?.toLowerCase() === sha1.toLowerCase());
      return file === undefined ? null : { identifier: file.identifier, name: file.name, size: file.size, sha1, published: "" };
    },
    lookupPackedAll: async (_slug, crc32, size) => of("m").map(({ identifier, name }) => ({ identifier, name, size, crc32, published: "" })),
    archive: async () => {
      const [place] = of("at");
      return place === undefined ? null : { identifier: place.identifier, name: place.name, url: urlOf(place), size: place.size };
    },
    trusted: async () => new Set(of("t").map(({ identifier }) => identifier)),
    published,
    unproven: () => (sha1sOf(part).length > 0 ? [] : of("f").map((place) => ({ identifier: place.identifier, name: place.name, url: urlOf(place), size: place.size, sha1: "", md5: "", crc32: "" }))),
  };
}
