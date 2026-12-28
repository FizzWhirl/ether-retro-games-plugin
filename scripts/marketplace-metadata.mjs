// Derive the Marketplace package metadata from the full edition.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { network, removedHosts, removedSettings } from "../hosted/src/editions/marketplace.mjs";

const stage = process.argv[2];
const read = async (name) => JSON.parse(await readFile(name, "utf8"));
const write = (name, value) => writeFile(join(stage, name), JSON.stringify(value, null, 2) + "\n");

const manifest = await read("manifest.json");
manifest.ether.icon = "icon-marketplace.svg";
const permissions = manifest.ether.permissions;
permissions.network = permissions.network.filter((host) => !removedHosts.includes(host));
if (JSON.stringify(permissions.network) !== JSON.stringify(network)) throw new Error("Review Marketplace network permissions");
permissions.secrets = permissions.secrets.filter((key) => !removedSettings.includes(key));
const setup = manifest.ether.contributes.setup;
setup.steps = setup.steps.filter((step) => step.key !== "account");
const sources = setup.steps.find((step) => step.key === "sources");
sources.title = "Set up your indexers";
sources.body = "Indexers set up in Ether can find and check a copy when you open a game. TIC-80 games come from the TIC-80 website.";
await write("manifest.json", manifest);

const settings = await read("settings.schema.json");
for (const group of settings.groups) {
  group.fields = group.fields.filter((field) => !removedSettings.includes(field.key));
  if (group.title === "Internet Archive") {
    group.title = "Metadata and achievements";
    delete group.description;
  }
}
await write("settings.schema.json", settings);
