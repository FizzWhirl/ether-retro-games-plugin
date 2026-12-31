// The places a source plugin names for one file (`Place`, ADR-0128), as an index to look the file up in: the library then
// streams, downloads and checks it as the full plugin does what its own index holds.

import type { FileIndex, Part } from "../intake/resolve.ts";
import { itemFileUrl } from "../providers/collections.ts";
import { passedBy } from "../sources/remote-streams.ts";
import type { Place } from "./stock.ts";

/** The places to look in by turns: all but the game's archives with its first archive, then each other archive alone. */
export function eachArchive(places: readonly Place[]): Place[][] {
  const isArchive = ({ how }: Place): boolean => how === "a" || how === "t";
  const [first, ...others] = places.filter(isArchive);
  if (places.length === 0) return [];
  return [[...places.filter((place) => !isArchive(place)), ...(first === undefined ? [] : [first])], ...others.map((archive) => [archive])];
}

export function placesIndex(places: readonly Place[], part: Pick<Part, "sha1" | "crc32">): FileIndex {
  const of = (hows: string): Place[] => places.filter(({ how }) => hows.includes(how));
  return {
    readiness: async () => "complete",
    lookupDigest: async (_slug, sha1) => {
      const [file] = of("f");
      return file === undefined ? null : { identifier: file.identifier, name: file.name, size: file.size, sha1, published: "" };
    },
    lookupPackedAll: async (_slug, crc32, size) => of("m").map(({ identifier, name }) => ({ identifier, name, size, crc32, published: "" })),
    // One found not to hold the file is passed by, and the next is looked at.
    archive: async (host) => {
      for (const { identifier, name, size } of of("at")) {
        const url = itemFileUrl(identifier, name);
        if (part.sha1 === "" || (await passedBy(host.kv, part.sha1, url)) === null) return { identifier, name, url, size };
      }
      return null;
    },
    trusted: async () => new Set(of("t").map(({ identifier }) => identifier)),
  };
}
