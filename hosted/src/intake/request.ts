// Small readers of a resolve or job request body, shared by the resolve route and the modules it calls.

import { utf8Encode } from "../sources/bytes.ts";

/** A request body parsed, or an empty object when it is not JSON. */
export function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

/** The first non-blank string among the values, or "". */
export function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return "";
}

/** The external id of the item a resolve or job request names (`item.id`), or "" when it names none. */
export function itemIdOf(body: unknown): string {
  return String((body as { item?: { id?: unknown } } | null)?.item?.id ?? "");
}

/** The game id an item's external id carries (`game.<slug>.<id>`), or null. */
export function gameIdOf(body: unknown): number | null {
  const match = /^game\.[^.]+\.(\d+)$/.exec(itemIdOf(body));
  return match === null ? null : Number(match[1]);
}

/**
 * The title a resolve or job request names, by one rule for the play, a ticket and its job, so each
 * decides the listed copy (`intake/listed-copy.ts`) from the same name: the item's title, the
 * request's own (a probe's request is flat), then the sort titles, the catalogue's normalisation of the
 * same name. **The title lives at `item.title`**: `core.KindResolveRequest` is `{libraryKey, item,
 * partIndex, client}`, and reading `body.title` alone once made the index answer "nothing named
 * like" for a game it held (`Combat - Tank-Plus`).
 */
export function requestTitle(body: unknown): string {
  const parsed = body as { item?: { title?: unknown; sortTitle?: unknown }; title?: unknown; sortTitle?: unknown } | null;
  return firstString(parsed?.item?.title, parsed?.title, parsed?.item?.sortTitle, parsed?.sortTitle);
}

/** The most a job's label may be, in UTF-8 bytes: Ether drops a longer one whole (`jobLabelLimit`). */
export const JOB_LABEL_BYTES = 1024;

/**
 * The label a pending reply gives the job it starts, for the owner's Background jobs card (#974),
 * which otherwise shows only the route, `/ether/job/prepare-item`, for every game. Cut at a
 * character to fit: Ether drops an over-long label rather than cutting it.
 */
export function jobLabel(text: string): string {
  let label = text.trim().replace(/\s+/g, " ");
  if (utf8Encode(label).length <= JOB_LABEL_BYTES) return label;
  const chars = Array.from(label);
  while (chars.length > 0 && utf8Encode(`${chars.join("")}…`).length > JOB_LABEL_BYTES) chars.pop();
  label = `${chars.join("")}…`;
  return label;
}
