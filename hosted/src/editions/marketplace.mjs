import { readFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";

// Marketplace build inputs. The full edition's files are also its source of truth.
export const removedSettings = [
  "sourceArchiveOrg", "sourceRRoms", "sourceNoPayStation", "sourceMinerva",
  "archiveOrgUsername", "archiveOrgPassword",
];

export const removedHosts = [
  "archive.org", "*.archive.org", "nopaystation.com", "*.dl.playstation.net", "minerva-archive.org",
];

export const network = [
  "raw.githubusercontent.com", "hasheous.org", "tic80.com", "github.com",
  "release-assets.githubusercontent.com", "id.twitch.tv", "api.igdb.com", "retroachievements.org",
];

export const marketplace = {
  minifyWhitespace: false,
  minifyIdentifiers: false,
  minifySyntax: true,
};

// These modules are delivery paths that have no Marketplace implementation. Substitute the empty
// answers that their shared callers already understand. Do this at resolution time, so the full
// provider files and their embedded data never enter the Marketplace bundle graph.
const absent = {
  "romm/firmware": { firmware: "firmware", firmwareIdentifiers: "firmwareIdentifiers", firmwareByPlatform: "firmwareByPlatform", firmwareContent: "firmwareContent" },
  "providers/registry": { loadProviders: "loadProviders", orderProviders: "orderProviders" },
  "sources/psn": { catalogueBody: "catalogueBody" },
  "sources/extras-index": { extrasOf: "noExtras" },
  "sources/restricted": { restrictedItems: "empty", beyondAccount: "disabled", noteRefusal: "missing", needsAccountReason: "missing" },
  "intake/listed-copy": {
    readRecordsOnce: "untouched", decisionFor: "listedDecision", listedArchives: "emptyMap",
    wholeSizes: "emptyMap", asFolderFor: "omitted", servesCopy: "disabled", servesWhole: "disabled",
    archiveMime: "missing", archiveOrigin: "missing", provenWords: "missing",
  },
  "intake/disc-chd": { discChd: "missing" },
  "intake/chd-set": {
    chdSetsToken: "missing", chdSetPlan: "missing", chdSetSource: "missing",
    recordChdSet: "missing", chdFileName: "missing", CHD_SET_PLATFORMS: "emptyPlatforms",
  },
  "intake/sourced": { sourcesBuiltAt: "missing", heldExactly: "missing", heldNamed: "missing", sourcedGame: "missing" },
  "intake/health-census": { readCensus: "emptyObject", CENSUS_SOURCES: "supportedCensus", accessOf: "accessOf" },
  "providers/packs": { readsSoftwareList: "disabled", softwareListNames: "empty", packZipMember: "missing", memberBase: "untouched" },
  "providers/collections": { CollectionIndexer: "NoSetIndex", indexedArchive: "missing", itemFileUrl: "missing", isZip: "isZip", wantedKeys: "empty" },
  "providers/archiveorg": { digestMatches: "digestMatches", downloadUrl: "missing" },
  "sources/trusted": { checkTrusted: "missing", rememberTrusted: "missing", trustedArchive: "missing", confidentMatch: "missing", trustedMatch: "missing", trustedSets: "emptyPlatforms" },
  "sources/remote-streams": { failedStreamUrl: "missing", forgetUnfetched: "missing", noteAbsent: "missing", noteOffered: "missing", noteUnread: "missing", passedBy: "missing", rememberRemote: "disabled", streamGate: "missing" },
  "sources/archive-account": {
    accountConfigured: "disabled", bindCall: "missing", withArchiveAccount: "plainFetch",
    signSources: "unsigned", signWithHeldSession: "unsigned", sessionForSources: "missing",
    accountNote: "missing", accountRefused: "disabled", accountState: "emptyObject",
  },
};

export function marketplaceSources(root) {
  const src = resolve(root, "src");
  return {
    name: "marketplace-sources",
    setup(build) {
      build.onLoad({ filter: /\.ts$/ }, async ({ path }) => {
        const name = relative(src, path).replaceAll("\\", "/").replace(/\.ts$/, "");
        if (name.startsWith("../")) return;
        if (Object.hasOwn(absent, name)) {
          const exports = Object.entries(absent[name]).map(([key, value]) => `${value} as ${key}`);
          return { contents: `export { ${exports.join(", ")} } from "${resolve(src, "editions/marketplace.ts")}";`, loader: "ts" };
        }
        let contents = await readFile(path, "utf8");
        contents = contents.replace(/^[ \t]*\/\/ @full-only\n[\s\S]*?^[ \t]*\/\/ @end-full\n/gm, "");
        contents = contents.replace(/^[ \t]*\/\/ @marketplace (.*)$/gm, "$1");
        if (contents.includes("// @full-only") || contents.includes("// @end-full")) throw new Error(`Unpaired edition marker in ${name}`);
        if (name === "sources/pinned") {
          // The pinned table is generated with one row per platform. Leave list-only platforms
          // eligible for prebuilt metadata, but give their fallback no downloadable list.
          const allowedLists = new Set(["raw.githubusercontent.com", "hasheous.org"]);
          contents = contents.replace(/^  \{ slug: "([^"]+)", label: "([^"]+)", url: "(https:[^"]+)".*$/gm, (row, slug, label, url) => {
            const hosts = [...row.matchAll(/https:\/\/([^/]+)\//g)].map((match) => match[1]);
            if (hosts.every((host) => allowedLists.has(host))) return row;
            return `  { slug: ${JSON.stringify(slug)}, label: ${JSON.stringify(label)}, url: "https://github.com/FizzWhirl/ether-retro-games-plugin", format: "none", authority: "", license: "" },`;
          });
        }
        // These are source comments, including notes about how full builds were measured.
        // Keep module headings and comments about code that ships in this edition.
        const sourceNote = /archive\.org|internet archive|minerva|en-?roms|romhacking|r-?roms|nopaystation|picowesome/i;
        contents = contents.replace(/^[ \t]*\/\/[^\n]*|^[ \t]*\/\*\*[\s\S]*?\*\//gm,
          (comment) => sourceNote.test(comment) ? "" : comment);
        if (name === "sources/hasheous") {
          // The name is short for lowercased file names and resembles an excluded source.
          contents = contents.replace(/\blowerRoms\b/g, "lowerFileNames");
        }
        return { contents, loader: "ts", resolveDir: dirname(path) };
      });
    },
  };
}
