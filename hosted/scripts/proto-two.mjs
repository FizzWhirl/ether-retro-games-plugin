// PROTOTYPE. Builds the listing package and the source package into .tmp/.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { missingGlobals } from "./guest-globals.ts";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const version = process.argv[2] ?? "1.0.5";
// `swap`: the source package takes the full plugin's id, so Ether keeps using that plugin's own saved sign-ins.
const swap = process.argv[3] === "swap";
const LISTING_ID = swap ? "community.fizzwhirl.retro-games-listing" : "community.fizzwhirl.retro-games";
const SOURCES_ID = swap ? "community.fizzwhirl.retro-games" : "community.fizzwhirl.retro-games-sources";
const bundle = async (entry, listing) => {
  const out = await build({ entryPoints: [resolve(root, "hosted/src", entry)], bundle: true, write: false, format: "iife", platform: "neutral", target: ["es2022"], legalComments: "none", define: { __LISTING__: String(listing), __PLUGIN_ID__: JSON.stringify(listing ? LISTING_ID : SOURCES_ID) } });
  const code = out.outputFiles[0].text;
  const bad = missingGlobals(code); if (bad.length) throw new Error(bad.join("\n"));
  return code;
};
const full = JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8"));
// Each package shows only its own settings: the sources and the sign-in go with the plugin that uses them.
const schema = JSON.parse(readFileSync(resolve(root, "settings.schema.json"), "utf8"));
const OF_SOURCES = new Set(["sourceArchiveOrg", "sourceRRoms", "sourceNoPayStation", "sourceMinerva", "archiveOrgUsername", "archiveOrgPassword"]);
const settingsOf = (mine) => ({ ...schema, groups: schema.groups.map((group) => ({ ...group, fields: group.fields.filter((field) => mine(field.key)) })).map((group) => (group.id === "accounts" && !mine("archiveOrgUsername") ? { ...group, title: "Accounts", description: "Optional." } : group)).filter((group) => group.fields.length > 0) });
const pack = (name, manifest, code, settings, extra) => {
  const stage = resolve(root, ".tmp", name); rmSync(stage, { recursive: true, force: true }); mkdirSync(resolve(stage, "hosted/dist"), { recursive: true });
  writeFileSync(resolve(stage, "manifest.json"), JSON.stringify(manifest, null, 2)); writeFileSync(resolve(stage, "hosted/dist/plugin.js"), code);
  writeFileSync(resolve(stage, "settings.schema.json"), JSON.stringify(settings, null, 2));
  for (const file of extra) cpSync(resolve(root, file), resolve(stage, file), { recursive: true });
  rmSync(`${stage}.etherpkg`, { force: true }); execFileSync("zip", ["-qrX", `${stage}.etherpkg`, "."], { cwd: stage });
  console.log(`${stage}.etherpkg ${(code.length / 1024).toFixed(0)} KiB`);
};
const listing = structuredClone(full); listing.version = version; listing.id = LISTING_ID;
listing.ether.permissions.network = full.ether.permissions.network.filter((host) => !/archive\.org|nopaystation|playstation\.net/.test(host));
const steps = listing.ether.contributes.setup.steps;
listing.ether.contributes.setup.steps = steps.filter((step) => step.key !== "account");
steps.find((step) => step.key === "sources").body = "This plugin lists games and holds none. Install a source plugin to download them; indexers and a debrid service in Ether can add more.";
pack("listing", listing, await bundle("entry.ts", true), settingsOf((key) => !OF_SOURCES.has(key)), ["icon.svg", "logos"]);
const SOURCE = { class: "indexer", scope: "shared", abilities: ["search"], search: { categories: [1000, 4000], lookups: ["rom", "set", "chd", "quicker", "whole", "bios", "held"], background: true } };
const sources = structuredClone(full); sources.version = version; sources.id = SOURCES_ID; sources.name = "Retro Games Sources";
sources.ether.capabilities = ["kind_resolver", "stream_source"];
if (swap) sources.ether.capabilities.push("catalog_provider");
sources.ether.summary = "Finds copies for Retro Games";
sources.ether.schedule = [{ call: "/ether/schedule/index", every: "15m" }];
delete sources.ether.contributes.frontendAdapters; delete sources.ether.contributes.setup; delete sources.ether.setup;
sources.ether.contributes.source = SOURCE;
delete sources.ether.contributes.mediaKinds[0].present;
if (!swap) { delete sources.ether.contributes.mediaKinds[0].browse; delete sources.ether.contributes.mediaKinds[0].sync; }
delete sources.ether.contributes.pages;
delete sources.ether.contributes.integrations;
pack("sources", sources, await bundle("source-plugin.ts", false), settingsOf((key) => OF_SOURCES.has(key)), ["icon.svg", "logos"]);
