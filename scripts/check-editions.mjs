// Check the files Ether will really install, not the source tree.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { deepEqual, equal, ok } from "node:assert/strict";
import { resolvePlatform } from "../hosted/src/sources/platforms.ts";
import { network, removedHosts, removedSettings, sourceSettings } from "../hosted/src/editions/marketplace.mjs";

const [edition, pkg] = process.argv.slice(2);
if (pkg === undefined) throw new Error("Usage: check-editions.mjs <marketplace|sources> <file.etherpkg>");
const extract = (name) => execFileSync("unzip", ["-p", pkg, name], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
const manifestText = extract("manifest.json");
const settingsText = extract("settings.schema.json");
const manifest = JSON.parse(manifestText);
const settings = JSON.parse(settingsText);

const full = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const keys = settings.groups.flatMap((group) => group.fields.map(({ key }) => key));

/** The Internet Archive's items that only the full plugin's code names: its text between the edition markers, and its source tables. */
function namedSets() {
  const tables = ["software-library.ts", "rroms.ts", "romhacking.ts", "enroms.ts", "picowesome.ts"];
  const texts = ["providers", "sources"].flatMap((folder) => readdirSync(new URL(`../hosted/src/${folder}/`, import.meta.url)).filter((file) => file.endsWith(".ts")).flatMap((file) => {
    const text = readFileSync(new URL(`../hosted/src/${folder}/${file}`, import.meta.url), "utf8");
    return tables.includes(file) ? [text] : [...text.matchAll(/\/\/ @full-only\n([\s\S]*?)\/\/ @end-full/g)].map(([, block]) => block);
  }));
  const names = texts.flatMap((text) => [...text.replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "").matchAll(/"([A-Za-z0-9][\w.-]{9,})"/g)].map(([, name]) => name));
  const sets = [...new Set(names)].filter((name) => /[-_.]/.test(name) && !["archive_org", "archive.org"].includes(name) && resolvePlatform(name) === null);
  ok(sets.length >= 20, "The full plugin's named sets were not found in its source");
  return sets;
}

/** Nothing of the sources the Marketplace refuses is in the package, by name, host, setting, set or BIOS file. */
function marketplace() {
  const excluded = [
    /softwarelibrary|minerva|nopaystation|playstation\.net|r[-_]?roms|megathread|retrobios|en-?roms|romhacking/i,
    /picowesome|total[_ ]dos[_ ]collection|fbnarcade-fullnonmerged|arcade_arquivista\.exe|rapatches/i,
    ...removedHosts.map((host) => host.replace(/^\*\./, "")),
    ...removedSettings,
    ...namedSets(),
  ];
  const biosNames = ["known_bios_files.json", "plugin_bios_files.json"].flatMap((file) => {
    const bios = JSON.parse(readFileSync(new URL(`../hosted/data/${file}`, import.meta.url), "utf8"));
    return Object.keys(bios).map((key) => key.slice(key.indexOf(":") + 1));
  });
  const problems = [];
  for (const [name, contents] of [["manifest.json", manifestText], ["settings.schema.json", settingsText], [manifest.ether.runtime.entry, extract(manifest.ether.runtime.entry)]]) {
    const matches = new Set();
    const lower = contents.toLowerCase();
    for (const needle of excluded) {
      const match = typeof needle === "string" ? (lower.includes(needle.toLowerCase()) ? needle : undefined) : contents.match(needle)?.[0];
      if (match !== undefined) matches.add(match);
    }
    for (const file of biosNames) {
      if (lower.includes(file.toLowerCase())) matches.add(file);
    }
    if (matches.size > 0) problems.push(`${name}: ${[...matches].join(", ")}`);
  }
  if (problems.length > 0) throw new Error(`Excluded source material in ${pkg}:\n${problems.join("\n")}`);

  deepEqual(manifest.ether.permissions.network, network);
  deepEqual(manifest.ether.permissions.secrets, ["archiveOrgPassword", "igdbClientSecret", "raApiKey"]);
  deepEqual(keys, [
    "platformsLeftOut", "listedKinds", "oneGameOneRomEnabled", "oneGameOneRomRegionOrder",
    "oneGameOneRomLanguages", "oneGameOneRomReadableOnly", "oneGameOneRomPreferOfficial",
    "oneGameOneRomPreferComplete", "sourceArchiveOrg", "sourceTic80", "indexerSkip", "downloadWaitMinutes",
    "archiveOrgUsername", "archiveOrgPassword",
    "igdbClientId", "igdbClientSecret", "raApiKey", "raUsername", "raPlayers",
    "aiCallsPerDay", "aiCollections", "aiCollectionsEssentials", "aiCollectionsEssentialPlatforms",
  ]);
  equal(manifest.id, full.id);
  // Below every full version, so that Ether never offers it to someone who installed the full plugin from a file.
  equal(manifest.version, full.version.replace(/^1\./, "0."));
}

/** The source plugin offers copies and nothing else: no library to browse, no server for devices. */
function sources() {
  equal(manifest.id, `${full.id}-sources`);
  equal(manifest.version, full.version);
  deepEqual(keys, sourceSettings);
  deepEqual(manifest.ether.permissions.network.filter((host) => /tic80|igdb/.test(host)), []);
  // It has no account: what needs one it gets from the library.
  equal(manifest.ether.permissions.secrets, undefined);
  deepEqual(manifest.ether.capabilities, ["kind_resolver", "stream_source"]);
  deepEqual(Object.keys(manifest.ether.contributes), ["source", "mediaKinds", "setup"]);
  // A kind with a library would put an empty one in Plex or Jellyfin.
  equal(manifest.ether.contributes.mediaKinds[0].library, undefined);
  // With the library's id it would write its lists to a cache that is not its own, which Ether refuses.
  ok(extract("hosted/dist/plugin.js").includes(`"${manifest.id}"`) && !extract("hosted/dist/plugin.js").includes(`"${full.id}"`), "The source plugin's code holds another plugin's id");
}

ok(["marketplace", "sources"].includes(edition), `Unknown edition ${edition}`);
ok(manifest.description.length <= 300, "Ether limits the manifest description to 300 characters");
({ marketplace, sources })[edition]();
console.log(`The ${edition} package passed: ${pkg}`);
