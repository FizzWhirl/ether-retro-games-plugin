// Derive an edition's manifest and settings from the full plugin's: `edition-metadata.mjs <marketplace|sources> <folder>`.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { network, removedHosts, removedSettings, sourceSettings } from "../hosted/src/editions/marketplace.mjs";

const [edition, stage] = process.argv.slice(2);
const read = async (name) => JSON.parse(await readFile(name, "utf8"));
const write = (name, value) => writeFile(join(stage, name), JSON.stringify(value, null, 2) + "\n");

/** Says what the source plugin is and gives the address of its newest version, which `release.yml` keeps in one place. */
const SOURCE_PLUGIN_PAGE = "https://github.com/FizzWhirl/ether-retro-games-plugin/blob/main/docs/source-plugin.md";

const manifest = await read("manifest.json");
const settings = await read("settings.schema.json");
const { ether } = manifest;
const { contributes, permissions } = ether;
ether.icon = `icon-${edition}.svg`;

const editions = {
  marketplace() {
    // Ether offers a Marketplace version to anyone with this id and a lower one, so the full plugin's
    // users would lose its sources. A leading 0 keeps this edition below every full version.
    if (!manifest.version.startsWith("1.")) throw new Error("Choose the Marketplace edition's version numbers for this major version");
    manifest.version = manifest.version.replace(/^1/, "0");
    manifest.description =
      "A catalogue of verified retro games for your handheld, with save sync, for the Argosy and Grout apps. Games are looked up by title on the Internet Archive and " +
      "your own indexers, and checked by checksum where there is one to compare. Some need your own archive.org account.";
    permissions.network = permissions.network.filter((host) => !removedHosts.includes(host));
    if (JSON.stringify(permissions.network) !== JSON.stringify(network)) throw new Error("Review Marketplace network permissions");
    permissions.secrets = permissions.secrets.filter((key) => !removedSettings.includes(key));
    // For the source plugin alone, which has files for members of the Internet Archive got with this plugin's account
    // (`members.ts`). It answers no search, and the category is one nothing searches.
    ether.capabilities.push("stream_source");
    contributes.source = { class: "indexer", scope: "shared", abilities: ["search"], search: { categories: [8999], lookups: ["members"] } };
    const { setup } = contributes;
    const step = (key) => setup.steps.find((each) => each.key === key);
    // After the account, which is this plugin's and serves both.
    setup.steps.splice(setup.steps.indexOf(step("account")) + 1, 0, {
      key: "sourcePlugin",
      title: "Add the sources plugin",
      // A link to the page and not to the package, so that people read what it is before they add it: the Marketplace asks
      // for that. No `link` to "/plugins?add=link": Ether v0.4.2 opens that box only from another page than this one.
      body: `A second plugin, which isn't part of the Marketplace, finds more games. [Open its page](${SOURCE_PLUGIN_PAGE}) to read what it does and copy its address. Then open Plugins in Ether, press "Add" (+), choose "From a link" and paste it.`,
      fields: [],
      test: "/ether/v1/setup/sourcePlugin/test",
      waitFor: true,
      required: false,
      optional: true,
    });
    for (const group of settings.groups) {
      group.fields = group.fields.filter((field) => !removedSettings.includes(field.key));
      if (group.id === "sources") group.description = "Where games are downloaded from, beside any source plugin you install. The fastest good copy wins.";
    }
  },

  sources() {
    manifest.id += "-sources";
    manifest.name = "Retro Games Sources";
    // The first finished Ether that lets another plugin copy a source plugin's files (braedonsaunders/ether#2158).
    manifest.minEther = "0.4.3";
    manifest.description =
      "Finds downloads for the Retro Games plugin from the Ether Marketplace. It has no games list of its own. " +
      "The full Retro Games plugin has these sources built in and doesn't need it.";
    ether.summary = "Finds downloads for retro games";
    ether.capabilities = ["kind_resolver", "stream_source"];
    ether.schedule = [{ call: "/ether/schedule/index", every: "15m" }];
    permissions.network = permissions.network.filter((host) => !["hasheous.org", "tic80.com", "id.twitch.tv", "api.igdb.com", "retroachievements.org"].includes(host));
    delete permissions.secrets;
    delete permissions.catalog;
    delete permissions.ai;
    const [kind, ...temporary] = contributes.mediaKinds;
    ether.contributes = {
      source: { class: "indexer", scope: "shared", abilities: ["search"], search: { categories: [1000], lookups: ["rom", "bios", "stock"], background: true } },
      // No library: the kind is there for its cache, which holds the lists of where games are.
      mediaKinds: [{ key: kind.key, label: "Retro game sources", levels: kind.levels, fields: [], match: kind.match }, ...temporary],
      setup: {
        intro: "Finds downloads for the Retro Games plugin from the Marketplace. You need both.",
        closing: "You're set up. Download games on your device as usual.",
        steps: [
          {
            key: "index",
            title: "Get the download lists",
            // Ether runs a schedule for the first time within seconds of installing, so there is nothing to press.
            body: "This runs in the background, so you can continue. Most cartridge consoles are ready in about half an hour, the rest in a few hours.",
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
      .map((group) => ({ ...group, fields: group.fields.filter((field) => sourceSettings.includes(field.key)) }))
      .filter((group) => group.fields.length > 0);
  },
};

if (editions[edition] === undefined || stage === undefined) throw new Error("Usage: edition-metadata.mjs <marketplace|sources> <folder>");
editions[edition]();
await write("manifest.json", manifest);
await write("settings.schema.json", settings);
