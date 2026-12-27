// Who each person is on RetroAchievements (`ra-progress.ts`): one username on the card, for a server one
// person uses, or a table in the plugin's settings where the owner picks each person from Ether's own
// list. The card cannot hold the table: Ether fills a `viewer` column's choices on the settings page and
// in the guided setup, not on a card (`ContentIntegrations.tsx`, v0.4.2-beta.10).

/** The card's setting: the one player, used only while {@link RA_PLAYERS} names nobody. */
export const RA_USERNAME = "raUsername";
/** The settings page's table: rows of `{viewer, player}`, the viewer being Ether's id, so a rename changes nothing. */
export const RA_PLAYERS = "raPlayers";
/** A RetroAchievements username, or the ULID that stands for one. */
const PLAYER = /^[A-Za-z0-9_]{2,26}$/;

interface Row {
  viewer: string;
  player: string;
}

/** The table's rows, without the ones left blank; null when the value is no table. */
function rowsOf(value: unknown): Row[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const said = (cell: unknown): string => (typeof cell === "string" || typeof cell === "number" ? String(cell).trim() : "");
  return (value as Array<Partial<Record<keyof Row, unknown>> | null>)
    .map((row) => ({ viewer: said(row?.viewer), player: said(row?.player) }))
    .filter((row) => row.viewer !== "" || row.player !== "");
}

/** Every player the settings name. */
export function playersNamed(document: Readonly<Record<string, unknown>>): string[] {
  const rows = rowsOf(document[RA_PLAYERS]) ?? [];
  if (rows.length > 0) return rows.map((row) => row.player).filter((player) => PLAYER.test(player));
  const alone = document[RA_USERNAME];
  return typeof alone === "string" && PLAYER.test(alone.trim()) ? [alone.trim()] : [];
}

/** Why the card's username cannot be used, or null. */
export function raUsernameProblem(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "" || PLAYER.test(value.trim())) return null;
  return "Enter one RetroAchievements username. For several people, add each under Achievements in the plugin's settings.";
}

/** Why the table cannot be used, or null. */
export function raPlayersProblem(value: unknown): string | null {
  const rows = rowsOf(value);
  if (rows === null) return "Enter a list of people.";
  if (rows.some((row) => row.viewer === "")) return "Choose a person for each username.";
  if (rows.some((row) => row.player === "")) return "Enter a RetroAchievements username for each person.";
  const bad = rows.find((row) => !PLAYER.test(row.player));
  if (bad !== undefined) return `${bad.player.slice(0, 40)} is not a RetroAchievements username.`;
  return new Set(rows.map((row) => row.viewer)).size < rows.length ? "List each person once." : null;
}

/**
 * The player a viewer is, or null. Once the table names anyone, only the people in it have one: the
 * card's username would otherwise show one person's achievements to everyone the owner left out.
 */
export function raPlayer(document: Readonly<Record<string, unknown>>, viewer: string): string | null {
  const rows = rowsOf(document[RA_PLAYERS]) ?? [];
  if (rows.length === 0) return playersNamed(document)[0] ?? null;
  const player = rows.find((row) => row.viewer === viewer)?.player ?? "";
  return PLAYER.test(player) ? player : null;
}
