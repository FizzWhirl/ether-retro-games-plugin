// Ether's guided setup (Plugin setup, Ether v0.4.0, ether#1358): what each step the manifest declares
// in `contributes.setup.steps` checks, and the small record the RomM routes keep so the last two
// steps can tell.
//
// | Step | The wizard does | Passes when |
// |---|---|---|
// | catalogue | **Build the catalogue** (the Build job), then waits | a build is running, or games are in |
// | account | the Internet Archive fields and their test (`routes/owner.ts`); optional | the account signs in |
// | extras | the IGDB and RetroAchievements fields and their combined test (`routes/owner.ts`); optional | each configured service accepts its keys |
// | collections | the themed collections settings; optional | the owner continues or skips |
// | sources | a link to Ether's Sources, then waits; optional | Ether lists an indexer or its debrid service is on |
// | sourcePlugin | the address of Retro Games Sources and Ether's **Install from a link**, then waits; optional, Marketplace version only | that plugin is installed and on |
// | device | a link to Apps in its text and Ether's pairing panel (`pairing: {adapter}`) | Ether holds the pairing |
// | game | waits | Ether's resolve of a game a device asked to download answered a source, or a device reported a play |
//
// **A download's redirect is not a download.** The content route answers 302 to Ether's stream before
// any source is looked for, and a game with none then gets 409 from Ether, so the game step waits for
// the resolve Ether makes for that ticket to answer at least one source (`noteResolved`). Bytes reach
// the device from Ether's media route, which the plugin never sees, so the step says the game is
// ready, not that it was downloaded.
//
// A step's test has `TestSetupStep`'s deadline, and a step that waits (`waitFor`) is tested on each of
// the wizard's polls while the drawer is open (`SetupWizard.tsx`, `useInterval`), so each reads one or two small records and never the network (the account and IGDB tests
// are the exceptions, and are the owner's press). No step is required: a required step hides the
// library until it passes (`SetupBlockers`). Contract: docs/upstream/contract.md, "Guided setup".

import type { Host, KvService } from "../host.ts";
import { activeRun } from "./build-run.ts";
import { plural, sortIndexers, type ListedIndexer } from "./health-view.ts";

/** What the RomM routes have seen, for the last two steps. */
export const SETUP_KEY = "setup:v2:progress";

/** A game a device asked to download: its item's external id, the file it asked for, and the client. */
export interface DownloadAsked {
  item: string;
  file: string;
  client?: string;
}

export interface SetupProgress {
  /** When a RomM route first answered a device, and which client it named (none when unnamed). */
  deviceAt?: number;
  client?: string;
  /** The latest download a device asked for, until one is ready. */
  asked?: DownloadAsked;
  /**
   * When a game a device asked for was first ready (Ether's resolve answered a source; `ready` is
   * that download) or a device first reported a play (no `ready`).
   */
  gameAt?: number;
  ready?: DownloadAsked;
}

/** A step test's answer as Ether reads it (`SetupTestResult`); an action's adds a job to start. */
export interface SetupReply {
  ok: boolean;
  detail: string;
}

/** The job **Build the catalogue** starts: the owner page's Build (`/ether/job/build-catalogue`). */
export const SETUP_BUILD_JOB = "build-catalogue";

// What this instance knows is stored, so a device's every request does not read KV again. A record
// the owner clears by hand is written again only after the plugin restarts, which the step's own
// record in Ether (`plugins_setup`) outlives anyway.
let knownStored: SetupProgress = {};

/** Forget what this instance knows is stored: a test's fresh install. */
export function clearSetupNotes(): void {
  knownStored = {};
}

export async function readProgress(kv: KvService): Promise<SetupProgress> {
  const raw = await kv.get(SETUP_KEY);
  if (raw === null) return {};
  try {
    const parsed = JSON.parse(raw) as SetupProgress;
    return parsed !== null && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function note(kv: KvService, change: SetupProgress, has: (p: SetupProgress) => boolean): Promise<void> {
  if (has(knownStored)) return;
  const stored = await readProgress(kv);
  if (!has(stored)) await kv.put(SETUP_KEY, JSON.stringify({ ...stored, ...change }));
  knownStored = { ...knownStored, ...stored, ...change };
}

/** The client a request names in its User-Agent, as the steps say it; none when it names neither. */
export function clientOf(headers: Record<string, string> | undefined): string | undefined {
  const agent = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === "user-agent")?.[1] ?? "";
  if (/grout/i.test(agent)) return "Grout";
  if (/argosy/i.test(agent)) return "Argosy";
  return undefined;
}

/**
 * Note what a RomM route answered: any route reached is a device on the RomM app, and a heartbeat or
 * a play-session upload it accepted is a play. Called after each RomM route; after the first of each
 * it costs nothing. A download is noted by the content route itself ({@link noteDownloadAsked}).
 */
export async function noteRommRequest(
  kv: KvService,
  request: { method: string; path: string; headers?: Record<string, string> },
  status: number,
): Promise<void> {
  const now = Date.now();
  const client = clientOf(request.headers);
  await note(kv, { deviceAt: now, ...(client === undefined ? {} : { client }) }, (p) => p.deviceAt !== undefined);
  if (status >= 400) return;
  if (request.method === "POST" && (request.path === "/api/activity/heartbeat" || request.path === "/api/play-sessions")) {
    await note(kv, { gameAt: now }, (p) => p.gameAt !== undefined);
  }
}

/**
 * Note a download a device asked for, when the content route hands it Ether's stream ticket. The step
 * does not pass on this: the ticket is minted before any source is looked for ({@link noteResolved}).
 * Only the latest is kept, and nothing once the step has passed.
 */
export async function noteDownloadAsked(kv: KvService, asked: DownloadAsked): Promise<void> {
  if (knownStored.gameAt !== undefined || knownStored.asked?.item === asked.item) return;
  const stored = await readProgress(kv);
  if (stored.gameAt === undefined && stored.asked?.item !== asked.item) await kv.put(SETUP_KEY, JSON.stringify({ ...stored, asked }));
  knownStored = { ...knownStored, ...stored, ...(stored.gameAt === undefined ? { asked } : {}) };
}

/**
 * Note how Ether's resolve of an item was answered: at least one source for the game a device last
 * asked to download passes the game step. Called after every resolve; once the step has passed it
 * costs nothing, and before, one KV read when a source was answered.
 */
export async function noteResolved(kv: KvService, item: string, sources: number): Promise<void> {
  if (sources === 0 || item === "" || knownStored.gameAt !== undefined) return;
  const stored = await readProgress(kv);
  knownStored = { ...knownStored, ...stored };
  if (stored.gameAt !== undefined || stored.asked?.item !== item) return;
  const { asked, ...rest } = stored;
  const passed: SetupProgress = { ...rest, gameAt: Date.now(), ready: asked };
  await kv.put(SETUP_KEY, JSON.stringify(passed));
  knownStored = passed;
}

/**
 * The catalogue step passes once a build is running or games are in; the build carries on after. `games` is
 * how many the devices list, as the Game catalogue page counts them, not every version imported.
 */
export async function catalogueStep(host: Host, status: { running?: boolean; done: number; total: number; games: number }): Promise<SetupReply> {
  if (status.games > 0) {
    const rest = status.done < status.total ? "The rest follow by themselves." : "It is checked for changes daily.";
    return { ok: true, detail: `${plural(status.games, "game")} on ${status.done} of ${plural(status.total, "platform")}. ${rest}` };
  }
  if (status.running === true || status.done > 0 || (await activeRun(host.kv)) !== null) {
    return { ok: true, detail: "The catalogue is building. Games appear platform by platform, and the build carries on after you close this." };
  }
  return {
    ok: false,
    detail: "Choices saved. Press Build the catalogue to start.",
  };
}

/**
 * The indexers the settings offer to leave out (`indexerSkip`): every one Ether has enabled, by id,
 * labelled with its name. A local read (`sources.resolve` kind `indexers`), so it fits the options
 * route's 2 s; none when Ether cannot say.
 */
export async function indexerOptions(host: Host): Promise<Array<{ value: string; label: string }>> {
  try {
    const listed = (await host.sources?.resolve({ kind: "indexers" })) as { indexers?: ListedIndexer[] } | undefined;
    const options: Array<{ value: string; label: string }> = [];
    for (const indexer of listed?.indexers ?? []) {
      const value = indexer.indexerId || indexer.indexer;
      if (value) options.push({ value, label: indexer.indexer || value });
    }
    return options;
  } catch {
    return [];
  }
}

/** The Marketplace version's step for Retro Games Sources passes once that plugin is installed and on. */
export async function sourcePluginStep(host: Host): Promise<SetupReply> {
  try {
    const listed = (await host.sources?.resolve({ kind: "indexers" })) as { indexers?: ListedIndexer[] } | undefined;
    if (listed === undefined) throw new Error("no answer");
    return sortIndexers(listed.indexers ?? []).sourcePlugin
      ? { ok: true, detail: "Retro Games Sources is installed. Run its setup too: it has to read where games are kept before it can find them." }
      : { ok: false, detail: "Retro Games Sources is not installed yet, or it is turned off." };
  } catch {
    return { ok: false, detail: "Ether did not say which plugins it has. Checking again." };
  }
}

/**
 * The sources step passes once Ether lists an enabled indexer or its debrid service is on
 * (`sources.resolve` kinds `indexers` and `debrid`, local reads under `permissions.sources`).
 */
export async function sourcesStep(host: Host): Promise<SetupReply> {
  let indexers: ReturnType<typeof sortIndexers>;
  let debrid: boolean;
  try {
    const listed = (await host.sources?.resolve({ kind: "indexers" })) as { indexers?: ListedIndexer[] } | undefined;
    const policy = (await host.sources?.resolve({ kind: "debrid" })) as { enabled?: unknown } | undefined;
    if (listed === undefined || policy === undefined) throw new Error("no answer");
    indexers = sortIndexers(listed.indexers ?? []);
    debrid = policy.enabled === true;
  } catch {
    return { ok: false, detail: "Ether did not say which sources it has. Checking again." };
  }
  const parts: string[] = [];
  const { own } = indexers;
  if (own.length > 0) {
    const names = own.map((i) => i.indexer || i.indexerId || "unnamed");
    const shown = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
    parts.push(`Ether has ${own.length} ${own.length === 1 ? "indexer" : "indexers"}: ${shown}.`);
  }
  if (debrid) parts.push("Ether's debrid service is on.");
  // @marketplace if (debrid && own.length === 0 && !indexers.sourcePlugin) return { ok: false, detail: "Ether's debrid service is on, but it has nowhere to look. Install Retro Games Sources, or add an indexer in Sources." };
  if (parts.length === 0) {
    return {
      ok: false,
      // @full-only
      detail: "No indexer or debrid service is set up in Ether yet. Add one in Sources, or skip this step: the Internet Archive needs neither.",
      // @end-full
      // @marketplace detail: "No indexer or debrid service is set up in Ether yet. Add one in Sources, or skip this step.",
    };
  }
  return { ok: true, detail: parts.join(" ") };
}

/*
 * The device step is Ether's own pairing panel for the RomM adapter (`pairing: {adapter}`),
 * which passes once Ether holds the pairing; the plugin answers nothing for it. `deviceAt` is still
 * noted on a signed-in device's first RomM request (`routes/romm.ts`).
 */

/** The last step passes once a game a device asked for is ready, or a device has reported a play. */
export async function gameStep(host: Host): Promise<SetupReply> {
  const progress = await readProgress(host.kv);
  if (progress.gameAt === undefined) return { ok: false, detail: "Waiting for a device to download or play a game." };
  const ready = progress.ready;
  return {
    ok: true,
    detail: ready !== undefined ? `${ready.file} is ready for ${ready.client ?? "a device"}. You are set up.` : "A device is playing a game. You are set up.",
  };
}
