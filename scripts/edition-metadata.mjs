// Derive an edition's manifest and settings from the full plugin's: `edition-metadata.mjs <marketplace|sources> <folder>`.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { network, removedHosts, removedSettings } from "../hosted/src/editions/marketplace.mjs";

const [edition, stage] = process.argv.slice(2);
const read = async (name) => JSON.parse(await readFile(name, "utf8"));
const write = (name, value) => writeFile(join(stage, name), JSON.stringify(value, null, 2) + "\n");

const RELEASES = "https://github.com/FizzWhirl/ether-retro-games-plugin/releases";
/** Always the newest version (`release.yml`), so that Ether finds updates at the address the owner installed from. */
const SOURCE_PLUGIN = `${RELEASES}/download/sources/sources.etherpkg`;

const manifest = await read("manifest.json");
const settings = await read("settings.schema.json");
const { ether } = manifest;
const { contributes, permissions } = ether;
ether.icon = "icon-marketplace.svg";

// Ether shows a library in every app it can, unless each is turned off here.
const noApps = Object.fromEntries(["vela", "plex", "mediaBrowser", "stremio", "xtream", "silo"].map((app) => [app, { default: false }]));

const editions = {
  marketplace() {
    // Ether offers a Marketplace version to anyone with this id and a lower one, so the full plugin's
    // users would lose its sources. A leading 0 keeps this edition below every full version.
    if (!manifest.version.startsWith("1.")) throw new Error("Choose the Marketplace edition's version numbers for this major version");
    manifest.version = manifest.version.replace(/^1/, "0");
    manifest.description =
      "A catalogue of verified retro games for your handheld, with save sync, for the Argosy and Grout apps. TIC-80 games download by themselves. " +
      "Others need your own indexers or a source plugin, installed from its own page and not part of the Marketplace. Discs and patched games come later.";
    permissions.network = permissions.network.filter((host) => !removedHosts.includes(host));
    if (JSON.stringify(permissions.network) !== JSON.stringify(network)) throw new Error("Review Marketplace network permissions");
    permissions.secrets = permissions.secrets.filter((key) => !removedSettings.includes(key));
    const { setup } = contributes;
    setup.steps = setup.steps.filter((step) => step.key !== "account");
    const step = (key) => setup.steps.find((each) => each.key === key);
    step("catalogue").body = step("catalogue").body.replace("the games you can download; it does not download them", "verified games; it does not download them");
    setup.steps.splice(setup.steps.indexOf(step("sources")), 0, {
      key: "sourcePlugin",
      title: "Add the Retro Games Sources plugin",
      // Ether takes 300 characters and shows links only, so the address is there to copy. No `link` to "/plugins?add=link":
      // Ether v0.4.2 opens that box only from another page, and the setup is on this one.
      body: `Finds most games. It has [its own page](${RELEASES}/tag/sources) and isn't part of the Marketplace. Copy this, close setup, press Add and From a link: ${SOURCE_PLUGIN}`,
      fields: [],
      test: "/ether/v1/setup/sourcePlugin/test",
      waitFor: true,
      required: false,
      optional: true,
    });
    step("sources").title = "Add your own indexers";
    step("sources").body = "Indexers and a debrid service in Ether find more games and are often faster. TIC-80 games need neither. Disc games and patched games come later.";
    step("game").body = "On the device, open a game that is one file and download it. The first one can take a few minutes while a copy is found and checked.";
    for (const group of settings.groups) {
      group.fields = group.fields.filter((field) => !removedSettings.includes(field.key));
      if (group.id === "sources") group.description = "TIC-80 games come from the TIC-80 website. Others come from your indexers and any source plugin you install.";
      if (group.id === "accounts") {
        group.title = "Metadata and achievements";
        delete group.description;
      }
    }
  },

  sources() {
    manifest.id += "-sources";
    manifest.name = "Retro Games Sources";
    manifest.description =
      "Finds downloads for the Retro Games plugin from the Ether Marketplace. It has no games list of its own. " +
      "The full Retro Games plugin has these sources built in and doesn't need it.";
    ether.summary = "Finds downloads for retro games";
    ether.capabilities = ["kind_resolver", "stream_source"];
    ether.schedule = [{ call: "/ether/schedule/index", every: "15m" }];
    permissions.network = permissions.network.filter((host) => !["hasheous.org", "tic80.com", "nopaystation.com", "*.dl.playstation.net", "id.twitch.tv", "api.igdb.com", "retroachievements.org"].includes(host));
    permissions.secrets = ["archiveOrgPassword"];
    delete permissions.catalog;
    delete permissions.ai;
    const [kind, ...temporary] = contributes.mediaKinds;
    const account = contributes.setup.steps.find((step) => step.key === "account");
    ether.contributes = {
      source: { class: "indexer", scope: "shared", abilities: ["search"], search: { categories: [1000], lookups: ["rom"], background: true } },
      // Ether v0.4.2 caches files only for a kind with a library: this one holds the lists of where games are, and no
      // games, so no app shows it. Drop `library` once the oldest Ether supported caches without one (ADR-0128).
      mediaKinds: [{ key: kind.key, label: "Retro game sources", library: { name: "Retro game sources" }, present: noApps, levels: kind.levels, fields: [], match: kind.match }, ...temporary],
      setup: {
        intro: "Lets the Retro Games plugin from the Ether Marketplace download from more places. Install that plugin too, if you haven't.",
        closing: "You're set up. Download a game on your device as usual; the lists are read again every week.",
        steps: [
          account,
          {
            key: "index",
            title: "Find where games are kept",
            // Ether runs a schedule for the first time within seconds of installing, so there is nothing to press.
            body: "This starts by itself and runs in the background, so you can go on. It reads lists, not games: the main cartridge consoles take about half an hour, and the rest a few hours. Each platform works as soon as its list is read.",
            fields: [],
            test: "/ether/v1/setup/index/test",
            waitFor: true,
            required: false,
          },
        ],
      },
    };
    delete ether.strings;
    settings.groups = settings.groups
      .map((group) => ({ ...group, fields: group.fields.filter((field) => removedSettings.includes(field.key) && field.key !== "sourceNoPayStation") }))
      .filter((group) => group.fields.length > 0);
  },
};

if (editions[edition] === undefined || stage === undefined) throw new Error("Usage: edition-metadata.mjs <marketplace|sources> <folder>");
editions[edition]();
await write("manifest.json", manifest);
await write("settings.schema.json", settings);
