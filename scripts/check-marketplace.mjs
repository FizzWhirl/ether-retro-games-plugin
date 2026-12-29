// Check the files Ether will really install, not the source tree.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { deepEqual, equal, ok } from "node:assert/strict";
import { network, removedHosts, removedSettings } from "../hosted/src/editions/marketplace.mjs";

const pkg = process.argv[2];
if (pkg === undefined) throw new Error("Usage: check-marketplace.mjs <file.etherpkg>");
const extract = (name) => execFileSync("unzip", ["-p", pkg, name], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
const manifestText = extract("manifest.json");
const settingsText = extract("settings.schema.json");
const manifest = JSON.parse(manifestText);
const settings = JSON.parse(settingsText);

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
deepEqual(settings.groups.flatMap((group) => group.fields.map(({ key }) => key)), [
  "platformsLeftOut", "listedKinds", "oneGameOneRomEnabled", "oneGameOneRomRegionOrder",
  "oneGameOneRomLanguages", "oneGameOneRomReadableOnly", "oneGameOneRomPreferOfficial",
  "oneGameOneRomPreferComplete", "sourceTic80", "indexerSkip", "downloadWaitMinutes",
  "igdbClientId", "igdbClientSecret", "raApiKey", "raUsername", "raPlayers",
  "aiCallsPerDay", "aiCollections", "aiCollectionsEssentials", "aiCollectionsEssentialPlatforms",
]);
ok(manifest.description.length <= 300, "Ether limits the manifest description to 300 characters");
equal(manifest.id, "community.fizzwhirl.retro-games");
console.log(`Marketplace package passed: ${pkg}`);
