import { PINNED_PLATFORMS } from "./pinned.ts";

/** A platform by the name the console uses; its slug when it is not pinned. */
export function labelOf(slug: string): string {
  return PINNED_PLATFORMS.find((platform) => platform.slug === slug)?.label ?? slug;
}
