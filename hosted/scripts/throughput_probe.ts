/**
 * Measures archive.org download throughput, to size a download against a deadline.
 *
 * Run: PROBE_BASE=https://archive.org/download/<item>/ node scripts/throughput_probe.ts [targetMb]
 * (PROBE_BASE names a No-Intro SNES item holding the files below)
 *
 * Why this exists: a 32 MiB limit was chosen when a resolve had 30 s. At the v0.3.11
 * tag `Manager.DeadlineFor` gives `/ether/v1/kinds/…/resolve` **5 s**, so the same
 * 32 MiB needs ~6.4 MB/s to fit — a number nobody had measured. This measures what a
 * cold download from archive.org actually delivers, at several sizes, so the limit can
 * be a decision instead of an assumption.
 *
 * It also reports the time-to-first-byte separately from the transfer rate, because a
 * 200 ms handshake is 4% of a 5 s budget and a 2 s one is 40%.
 */
const TARGET_MB = Number(process.argv[2] ?? 32);
const MB = 1024 * 1024;

/**
 * Real files from a No-Intro SNES item, picked from its measured size distribution:
 * p50 0.67 MiB, p90 1.61 MiB, p99 2.87 MiB, max 9.24 MiB. A probe that only tries a
 * huge file would answer a question nobody asks — the catalogue is almost entirely
 * small, so the budget has to be tested where the mass is.
 */
const BASE = process.env.PROBE_BASE ?? "";
if (!BASE) throw new Error("set PROBE_BASE to an archive.org download URL ending in /");
const SOURCES: Array<{ label: string; url: string }> = [
  {
    label: "median file (0.67 MiB)",
    url: BASE + "Super%20Nintendo/Kiki%20Kaikai%20-%20Nazo%20no%20Kuro%20Manteau%20%28Japan%29.zip",
  },
  {
    label: "p99 file (2.87 MiB)",
    url: BASE + "%5BT-Pt%5D%20Collection/Chrono%20Trigger%20%28USA%29%20%5BT-Pt%20by%20IPS%20Center%20v1.5%5D.zip",
  },
  {
    label: "largest plain file (9.24 MiB)",
    url: BASE + "%5BT-Pt%5D%20Collection/Cool%20Spot%20%28USA%29%20%5BT-Pt%20by%20Rangel%20Oblivion%20v20100419%5D.zip",
  },
];

async function measure(label: string, url: string, limitBytes: number): Promise<void> {
  const started = performance.now();
  let firstByteAt = 0;
  let received = 0;

  let response: Response;
  try {
    response = await fetch(url, { headers: { "User-Agent": "ether-retro-games-plugin-probe" } });
  } catch (error) {
    console.log(`  ${label}: request failed — ${error instanceof Error ? error.message : error}`);
    return;
  }
  if (!response.ok || response.body === null) {
    // A missing item is not a measurement; say so rather than reporting zero.
    console.log(`  ${label}: unavailable (${response.status})`);
    return;
  }

  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (firstByteAt === 0) firstByteAt = performance.now();
      received += value.byteLength;
      if (received >= limitBytes) break;
    }
  } catch (error) {
    console.log(`  ${label}: read failed at ${(received / MB).toFixed(1)} MiB — ${error}`);
    return;
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  const finished = performance.now();
  const ttfb = firstByteAt === 0 ? 0 : firstByteAt - started;
  const transferMs = Math.max(1, finished - firstByteAt);
  const mbps = received / MB / (transferMs / 1000);

  console.log(
    `  ${label}\n` +
      `    ${(received / MB).toFixed(1)} MiB in ${(transferMs / 1000).toFixed(2)} s ` +
      `= ${mbps.toFixed(1)} MB/s, first byte ${(ttfb / 1000).toFixed(2)} s`,
  );
  // The number the design actually needs: how large a file fits in the budget.
  for (const budget of [3, 5, 10]) {
    const fits = Math.max(0, mbps * Math.max(0, budget - ttfb / 1000)) * MB;
    console.log(`      at ${budget} s: ${(fits / MB).toFixed(1)} MiB fits`);
  }
}

console.log(`Probing archive.org throughput, up to ${TARGET_MB} MiB per source.\n`);
for (const source of SOURCES) {
  await measure(source.label, source.url, TARGET_MB * MB);
  console.log("");
}
