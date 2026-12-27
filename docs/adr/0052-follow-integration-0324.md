# ADR-0052: Follow Ether `integration/0324`: uploads hashed by Ether, saves and states up to 24 MiB

- **Status:** Accepted
- **Date:** 2026-11-27
- **Supersedes:** [ADR-0051](0051-adopt-ether-v0.3.23.md) as the pin, and its decision 3 (the limit is the hash)
- **Related:** [ether#870](https://github.com/braedonsaunders/ether/issues/870), [ether#882](https://github.com/braedonsaunders/ether/issues/882)
  (draft [60](../upstream/60-serve-durable-blobs.md)), `docs/upstream/contract.md` ("In the pin since
  `integration/0324`")

## Context

Under ADR-0051 the plugin read every staged upload to compute RomM's MD5 `content_hash`. QuickJS
hashes at about 1.4 s per MiB, so within the adapter's 30 s a save or state was capped at 12 MiB.
#870 asked Ether to hash uploads while staging them. The fix landed on `integration/0324`
(`a488e709e`), the branch v0.3.25 is cut from, about an hour after the request:

- every staged file carries `md5`, `sha1`, `crc32` and `sha256`;
- `cache.stat(ref)` answers the same digests;
- a route may declare up to 512 MiB, capped by an owner-set per-plugin upload limit that defaults to
  64 MiB.

## Decision

1. **Pin to `integration/0324` at `cca6a01d0`**, as ADR-0048 followed `integration/0323`. The manifest
   schema is re-vendored. The other plugin-host commits since v0.3.23 change nothing the plugin uses
   (paged `folders.list`, resolver rejection reasons in logs, video fingerprints).
2. **A staged file is never read into the plugin** (`intake/durable.ts` `readUpload`). Its part keeps
   only the staged file (ref, size, digests), and a store records Ether's MD5 and promotes the ref
   (`Keepable`, `describe`). A non-multipart staged body is read only up to 1 MiB
   (`MAX_READ_BODY_BYTES`), which holds every JSON body. A larger body is a raw save and stays
   staged. Bytes given any other way are still hashed by `md5.ts`.
3. **The limit is now the download, not the upload: 24 MiB** for a save, or for a state with its
   thumbnail (`MAX_KEPT_BYTES`). Upload routes are declared at 25 MiB.
   - An adapter reply still cannot serve a durable ref, so the first download copies the blob into
     the library cache through the plugin, and that copy has the adapter's 30 s.
   - **Measured live:** 7.4 s at 8 MiB, 21.6 s at 24 MiB; 40 MiB timed out with a 502.
   - Passing the base64 through without decoding (`base64Of`) did not change the rate. The cost is
     the bridge.
   - Accepting more than a download can return would lose the save the moment a client deleted its
     own copy, so the cap is set below what a download serves.
4. **Ask Ether to serve a durable ref from an adapter reply** (draft 60, filed as #882). With that, the limit
   becomes Ether's: 64 MiB by default, and up to 512 MiB if the owner raises it.

## Consequences

- **Measured live, 2026-11-27, on the test instance** (`integration/0324`, plugin 0.54.1):
  - Staged uploads took 0.1–0.3 s at 8, 24 and 40 MiB, each with a correct MD5. Under ADR-0051 they
    took 11.6 s at 8 MiB.
  - A 26 MiB body was refused at Ether's door.
  - The three existing saves are unchanged.
- A GameCube memory card (16 MiB) and most PS2 states now sync. A state over 24 MiB stays on the
  device until #882 is answered.
- Durable storage is still 1 GiB, shared as 384 MiB for saves and 512 MiB for states.
