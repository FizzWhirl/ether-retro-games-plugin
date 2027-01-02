import { readFile } from "node:fs/promises";
import { dirname } from "node:path";

// Strip only edition annotations. This preserves the original full bundle's bytes.
export const full = {
  plugins: [{
    name: "full-sources",
    setup(build) {
      build.onLoad({ filter: /\.ts$/ }, async ({ path }) => {
        const source = await readFile(path, "utf8");
        const contents = source.replace(/^[ \t]*\/\/ @(?:full-only|end-full|marketplace\s.*)\n/gm, "");
        return { contents, loader: "ts", resolveDir: dirname(path) };
      });
    },
  }],
};
