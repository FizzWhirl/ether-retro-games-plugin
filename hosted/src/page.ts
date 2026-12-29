// The owner's page, in Ether's ViewSpec dialect.
//
// Verified against `internal/viewspec` at the v0.3.11 branch head, not inferred from
// an example — the validator is closed, so a plausible-looking document is a
// rejection rather than a best-effort render. What it enforces, and what this module
// therefore respects:
//
//   * **Root keys are exactly** `specVersion`, `layout`, `header`, `body` (plus
//     `route` and `bodyClassName`, which are for the host). `specVersion` must be
//     `1`; `layout` is one of `list`, `detail`, `bare`.
//   * **The block union is closed.** A block with an unknown kind, or a known kind
//     with a stray property, is refused. So each block below names only fields the
//     validator allows for that kind.
//   * **Widget names come from a closed registry.** `ether.actionButton` is the one
//     that matters here; its props are `label` and `action` required, `params` and
//     `variant` optional.
//   * **Nesting stops at depth 6**, measured on the raw document.
//   * **Plugins may not use class-name fields** — that is how the console stays
//     un-restylable by us.
//   * A value may be a *field reference* — `{"$": "dataKey"}` — resolved from the
//     `data` object the page returns beside the spec. That is how the counts stay
//     live without the document being rebuilt per viewer.

/** A value in the document: a literal, or a reference into `data`. */
export type Value = string | number | { $: string };

export interface Block {
  kind: string;
  [key: string]: unknown;
}

export interface PageDocument {
  spec: {
    specVersion: 1;
    layout: "detail";
    header: Block[];
    body: Block[];
  };
  /** Display text, and the tables' rows, each row's values text too. */
  data: Record<string, string | ReadonlyArray<Record<string, string>>>;
  /** Seconds until Ether asks for the page again by itself; left out when nothing on it is moving. */
  nextRefreshSec?: number;
}

/** The page's tabs, in order; the first is what opens. */
export const PAGE_TABS = ["overview", "platforms", "problems"] as const;
export type PageTab = (typeof PAGE_TABS)[number];

/** Which tab a request asks for: Ether sends the page's `tab` parameter back as a query. */
export function pageTab(asked: string | undefined): PageTab {
  return PAGE_TABS.find((tab) => tab === asked) ?? "overview";
}

/** Rows of text, formatted by the plugin: a `date` cell would print the raw value. */
export type Rows = Array<Record<string, string>>;

/** How the catalogue stands: nothing built, building, a platform failed, up to date, or being checked again. */
export type Phase = "new" | "building" | "failed" | "ready" | "updating";

/** What the page reports: display text and rows, all of them strings, and what decides its layout. */
export interface PageText {
  title: string;
  subtitle: string;
  /** `level`, `label`, `value`: the status line. */
  status: Rows;
  /** The panel over the counts while the catalogue is not finished. */
  stateTitle: string;
  state: string;
  /** Games the devices list. */
  games: string;
  gamesSub: string;
  /** The share of them a source the install has read holds every file of. */
  copies: string;
  copiesSub: string;
  platforms: string;
  platformsSub: string;
  /** `id`, `what`, `why`, `href`: what the owner could still set up. */
  advice: Rows;
  /** `id`, `source`, `state`, `variant`, `games`. */
  sources: Rows;
  /** `id`, `platform`, `listed`, `copies`, `share`, `tone`, `needs`, `missing`. */
  platformRows: Rows;
  platformsNote: string;
  sort: string;
  dir: string;
  /** `id`, `game`, `platform`, `what`, `last`, `next`. */
  problems: Rows;
  problemsNote: string;
}

/** Only the tab on screen needs its rows (`routes/owner.ts`); the others stay empty. */
export interface PageData extends PageText {
  tab: PageTab;
  phase: Phase;
  /** The Platforms tab was searched, so an empty table is a search that found nothing. */
  searching: boolean;
  /** Some game needs an account or a debrid service, so the Platforms tab has a column for them. */
  locked: boolean;
  nextRefreshSec?: number;
}

/** An empty page's data, for the failure page and tests. */
export function emptyPage(tab: PageTab = "overview"): PageData {
  return {
    tab,
    phase: "new",
    searching: false,
    locked: false,
    title: "Game catalogue",
    subtitle: "Retro games for Grout and Argosy",
    status: [],
    stateTitle: "",
    state: "",
    games: "0",
    gamesSub: "",
    copies: "0",
    copiesSub: "",
    platforms: "0",
    platformsSub: "",
    advice: [],
    sources: [],
    platformRows: [],
    platformsNote: "",
    sort: "platform",
    dir: "asc",
    problems: [],
    problemsNote: "",
  };
}

/** A table column over each row's own fields. */
function column(header: string, cell: Record<string, unknown>, extra: { sort?: string; align?: "right" } = {}): Block {
  return { header: tr(header), ...extra, cell } as unknown as Block;
}

/** A cell of text from the row's `field`. */
function text(field: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { kind: "text", field: { $: field }, ...extra };
}

/** A column of figures, lined up on the right. */
function figures(header: string, field: string, extra: { sort?: string; cell?: Record<string, unknown> } = {}): Block {
  return column(header, text(field, { numeric: true, ...extra.cell }), { ...(extra.sort === undefined ? {} : { sort: extra.sort }), align: "right" });
}

function button(label: string, action: string, variant: "default" | "outline"): { widget: string; props: Record<string, string> } {
  return { widget: "ether.actionButton", props: { label: tr(label), action, variant } };
}

function table(rows: keyof PageText, columns: Block[], extra: Record<string, unknown> = {}): Block {
  return { kind: "table", variant: "app", rows: ref(rows), rowKey: { $: "id" }, columns, ...extra };
}

/** Whether the catalogue is finished, so the page needs no panel about building it. */
function finished(phase: Phase): boolean {
  return phase === "ready" || phase === "updating";
}

function overviewBlocks(data: PageData): Block[] {
  const blocks: Block[] = [{ kind: "widget", widget: "ether.healthStrip", props: { items: ref("status") } }];
  if (!finished(data.phase)) {
    blocks.push({
      kind: "panel",
      title: ref("stateTitle"),
      blocks: [{ kind: "text", content: ref("state") }, ...(data.phase === "new" ? [{ kind: "widget", ...button("build", "build", "default") }] : [])],
    });
  }
  // Three zeros say nothing before the first build.
  if (data.phase !== "new") {
    blocks.push({
      kind: "grid",
      blocks: [
        tile("play", "games", "games", "gamesSub"),
        // @full-only
        tile("check", "copies", "copies", "copiesSub"),
        // @end-full
        tile("tv", "platforms", "platforms", "platformsSub"),
      ],
    });
  }
  // Left out once everything is set up.
  if (data.advice.length > 0) {
    blocks.push({
      kind: "panel",
      title: tr("advice"),
      blocks: [table("advice", [column("advice_what", { kind: "link", field: { $: "what" }, href: { $: "href" } }), column("advice_why", text("why"))])],
    });
  }
  blocks.push({
    kind: "panel",
    title: tr("sources"),
    blocks: [
      table(
        "sources",
        [column("source", text("source", { tone: "strong" })), column("source_state", { kind: "badge", field: { $: "state" }, variant: { $: "variant" } }), figures("source_games", "games")],
        { empty: { title: tr("sources_empty") } },
      ),
    ],
  });
  return blocks;
}

function platformBlocks(data: PageData): Block[] {
  return [
    { kind: "text", content: ref("platformsNote"), tone: "muted" },
    { kind: "filter-bar", controls: { search: true }, searchPlaceholder: tr("platform_search") },
    table(
      "platformRows",
      [
        column("platform", text("platform", { tone: "strong" }), { sort: "platform" }),
        figures("platform_games", "listed", { sort: "listed" }),
        // @full-only
        figures("platform_copies", "copies", { sort: "copies", cell: { tone: { $: "tone" }, suffix: { field: { $: "share" } } } }),
        ...(data.locked ? [figures("platform_needs", "needs")] : []),
        figures("platform_missing", "missing", { sort: "missing" }),
        // @end-full
      ],
      {
        sorting: { basePath: "", sort: ref("sort"), dir: ref("dir") },
        empty: data.searching ? { title: tr("platforms_no_match") } : { title: tr("platforms_empty"), description: tr("platforms_empty_hint") },
      },
    ),
  ];
}

function problemBlocks(): Block[] {
  return [
    { kind: "text", content: ref("problemsNote"), tone: "muted" },
    table(
      "problems",
      [
        column("problem_game", text("game", { tone: "strong" })),
        column("platform", text("platform")),
        column("problem_what", text("what")),
        column("problem_last", text("last")),
        column("problem_next", text("next")),
      ],
      { empty: { title: tr("problems_empty"), description: tr("problems_empty_hint") } },
    ),
  ];
}

const TAB_BLOCKS: Record<PageTab, (data: PageData) => Block[]> = { overview: overviewBlocks, platforms: platformBlocks, problems: problemBlocks };

/**
 * A localised string reference.
 *
 * Ether's conformance kit rejects a **literal** in any user-visible property (`title`, `label`,
 * `content`, `description`, `text`, …) with
 *
 *   user-visible field "label" must use a $t:key reference or field binding, not literal string
 *
 * so every label and every paragraph on this page is a key into `ether.strings.en`. That rule only
 * fires once a page is *declared*, which is why it appeared at install and not before — and it is
 * the second thing that stopped the page being declared, after the 500 envelope.
 */
export function tr(key: string): string {
  return `$t:${key}`;
}

export function ref(key: keyof PageText): Value {
  return { $: key };
}

function tile(iconKey: string, label: string, value: keyof PageText, sub: keyof PageText): Block {
  return { kind: "stat-tile", iconKey, accent: "primary", label: tr(label), value: ref(value), sub: ref(sub) };
}

/**
 * The page an owner opens from Plugins → Retro Games → Game catalogue.
 *
 * Three tabs: **Overview** (how the catalogue stands, what is left to set up, which sources are on),
 * **Platforms** (how many of each platform's games are ready to download) and **Recent problems** (what
 * failed, in words an owner can act on). One tab's blocks are sent at a time, and Ether asks again when
 * another is chosen.
 *
 * **One button at a time**: Build before the first build, Check for updates in the header once it is
 * done or a platform failed, and none between, when there is nothing to press. Both return a job, which is how an owner gets
 * progress and a cancel button.
 */
export function cataloguePage(data: PageData): PageDocument {
  const { tab, phase, searching: _searching, locked: _locked, nextRefreshSec, ...shown } = data;
  return {
    spec: {
      specVersion: 1,
      layout: "detail",
      header: [{ kind: "page-header", title: ref("title"), description: ref("subtitle"), ...(phase === "ready" || phase === "failed" ? { actions: [button("update", "update", "outline")] } : {}) }],
      body: [
        {
          kind: "frame",
          frame: "ether.tabs",
          props: { param: "tab", tabs: PAGE_TABS.map((key) => ({ key, label: tr(`tab_${key}`) })) },
          blocks: TAB_BLOCKS[tab](data),
        },
      ],
    },
    data: shown,
    ...(nextRefreshSec === undefined ? {} : { nextRefreshSec }),
  };
}

/**
 * Check a document against the rules a plugin page must satisfy.
 *
 * A local mirror of the parts of `internal/viewspec` that a mistake is likely to hit,
 * so a bad document fails here instead of at install. It is deliberately not a
 * complete reimplementation: it validates the root shape, `specVersion`, `layout`,
 * the block kinds and properties this module emits, the widget registry, and the
 * nesting depth — which is everything `cataloguePage` can get wrong.
 */
export function validatePage(doc: PageDocument): string[] {
  const problems: string[] = [];
  const spec = doc.spec as Record<string, unknown>;

  for (const key of Object.keys(spec)) {
    if (!["specVersion", "layout", "header", "body", "route"].includes(key)) {
      problems.push(`spec.${key} is not an allowed root key`);
    }
  }
  if (spec.specVersion !== 1) problems.push("spec.specVersion must be 1");
  if (!["list", "detail", "bare"].includes(String(spec.layout))) {
    problems.push(`spec.layout ${String(spec.layout)} is not list, detail or bare`);
  }

  const walk = (value: unknown, path: string, depth: number): void => {
    if (!Array.isArray(value)) return;
    for (const [index, raw] of value.entries()) {
      const at = `${path}[${index}]`;
      const block = raw as Record<string, unknown>;
      const kind = String(block.kind ?? "");
      if (!ALLOWED[kind]) {
        problems.push(`${at}.kind ${JSON.stringify(kind)} is not a block kind we may use`);
        continue;
      }
      for (const key of Object.keys(block)) {
        if (!ALLOWED[kind]!.includes(key)) problems.push(`${at}.${key} is not allowed on a ${kind} block`);
      }
      if (kind === "widget") {
        if (!WIDGETS.has(String(block.widget))) problems.push(`${at}.widget ${String(block.widget)} is not registered`);
        const props = (block.props ?? {}) as Record<string, unknown>;
        if (block.widget === "ether.actionButton") {
          for (const required of ["label", "action"]) {
            if (!(required in props)) problems.push(`${at}.props.${required} is required`);
          }
        }
      }
      if (depth > MAX_DEPTH) problems.push(`${at} nests past the depth limit of ${MAX_DEPTH}`);
      walk(block.blocks, `${at}.blocks`, depth + 1);
    }
  };
  walk(spec.header, "spec.header", 1);
  walk(spec.body, "spec.body", 1);

  // Every `{$: key}` must resolve, or the console renders an empty cell and nobody
  // knows why.
  const data = new Set(Object.keys(doc.data));
  const checkRefs = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      for (const [index, entry] of value.entries()) checkRefs(entry, `${path}[${index}]`);
      return;
    }
    if (!value || typeof value !== "object") return;
    const object = value as Record<string, unknown>;
    if (typeof object.$ === "string" && !data.has(object.$)) {
      problems.push(`${path} refers to data.${object.$} which is not defined`);
    }
    for (const [key, entry] of Object.entries(object)) {
      // A table's columns and row key read each row, not `data`.
      if (key === "$" || key === "columns" || key === "rowKey") continue;
      checkRefs(entry, `${path}.${key}`);
    }
  };
  checkRefs(spec.header, "spec.header");
  checkRefs(spec.body, "spec.body");

  return problems;
}

/** Block kinds this page may use, and the properties each allows. */
const ALLOWED: Record<string, string[]> = {
  "page-header": ["kind", "title", "description", "actions"],
  "stat-tile": ["kind", "iconKey", "accent", "label", "value", "sub", "tone"],
  panel: ["kind", "title", "blocks", "iconKey", "hint"],
  text: ["kind", "content", "tone"],
  widget: ["kind", "widget", "props"],
  grid: ["kind", "blocks"],
  frame: ["kind", "frame", "props", "blocks"],
  "filter-bar": ["kind", "controls", "searchPlaceholder"],
  table: ["kind", "variant", "sorting", "rows", "rowKey", "columns", "empty"],
};

/** The closed Ether widget registry, from `internal/viewspec/widgets.go`. */
const WIDGETS = new Set([
  "ether.posterGrid",
  "ether.posterShelf",
  "ether.titleCard",
  "ether.liveChart",
  "ether.settingsForm",
  "ether.actionButton",
  "ether.titleMatch",
  "ether.healthStrip",
  "ether.channelRow",
  "ether.badge",
]);

/** `MaxBlockDepth` in `internal/viewspec/viewspec.go`. */
export const MAX_DEPTH = 6;
