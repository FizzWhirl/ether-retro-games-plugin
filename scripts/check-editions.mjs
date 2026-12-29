// Check the files Ether will really install, not the source tree.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { deepEqual, equal, ok } from "node:assert/strict";
import { network, removedHosts, removedSettings } from "../hosted/src/editions/marketplace.mjs";

const [edition, pkg] = process.argv.slice(2);
if (pkg === undefined) throw new Error("Usage: check-editions.mjs <marketplace|sources> <file.etherpkg>");
const extract = (name) => execFileSync("unzip", ["-p", pkg, name], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
const manifestText = extract("manifest.json");
const settingsText = extract("settings.schema.json");
const manifest = JSON.parse(manifestText);
const settings = JSON.parse(settingsText);

const full = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const keys = settings.groups.flatMap((group) => group.fields.map(({ key }) => key));

/** Nothing of the sources the Marketplace refuses is in the package, by name, host, setting or BIOS file. */
function marketplace() {
  const excluded = [
    /archive\.org|internet archive|archive_org|archiveAccount|no-archive-account|software.library|minerva|nopaystation|playstation\.net|r[-_]?roms|megathread|retrobios|en-?roms|romhacking/i,
    /picowesome|total[_ ]dos[_ ]collection|fbnarcade-fullnonmerged|arcade_arquivista\.exe|rapatches/i,
    ...removedHosts.map((host) => host.replace(/^\*\./, "")),
    ...removedSettings,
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
  deepEqual(manifest.ether.permissions.secrets, ["igdbClientSecret", "raApiKey"]);
  deepEqual(keys, [
    "platformsLeftOut", "listedKinds", "oneGameOneRomEnabled", "oneGameOneRomRegionOrder",
    "oneGameOneRomLanguages", "oneGameOneRomReadableOnly", "oneGameOneRomPreferOfficial",
    "oneGameOneRomPreferComplete", "sourceTic80", "indexerSkip", "downloadWaitMinutes",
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
  deepEqual(keys, removedSettings.filter((key) => key !== "sourceNoPayStation"));
  deepEqual(manifest.ether.permissions.network.filter((host) => /playstation|tic80|igdb/.test(host)), []);
  deepEqual(manifest.ether.permissions.secrets, ["archiveOrgPassword"]);
  deepEqual(manifest.ether.capabilities, ["kind_resolver", "stream_source"]);
  deepEqual(Object.keys(manifest.ether.contributes), ["source", "mediaKinds", "setup"]);
  // Its empty library must not turn up in Plex or Jellyfin as a film library.
  const present = manifest.ether.contributes.mediaKinds[0].present;
  for (const app of ["vela", "plex", "mediaBrowser", "stremio", "xtream", "silo"]) equal(present?.[app]?.default, false, `The source plugin's empty library would show in ${app}`);
  // With the library's id it would write its lists to a cache that is not its own, which Ether refuses.
  ok(extract("hosted/dist/plugin.js").includes(`"${manifest.id}"`) && !extract("hosted/dist/plugin.js").includes(`"${full.id}"`), "The source plugin's code holds another plugin's id");
}

ok(["marketplace", "sources"].includes(edition), `Unknown edition ${edition}`);
ok(manifest.description.length <= 300, "Ether limits the manifest description to 300 characters");
({ marketplace, sources })[edition]();
console.log(`The ${edition} package passed: ${pkg}`);
