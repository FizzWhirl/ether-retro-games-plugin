// En-ROMs' DATs for the catalogue build (`src/sources/enroms.ts`, ADR-0091), read with the owner's
// archive.org keys (IA_ACCESS, IA_SECRET; `build-catalogue-local.sh` sources them, never printing them).
//
// **Redirects are followed by hand.** archive.org answers a download with a 302 to a storage server
// (`dn….ca.archive.org`, `ia….us.archive.org`), which serves En-ROMs only to a signed request; Node's
// fetch drops `Authorization` on a cross-origin redirect, and the storage server then answers "Item not
// available" (verified 2026-12-17). The login is re-sent to archive.org hosts only.

/** The owner's archive.org S3-style keys. */
export interface ArchiveOrgKeys {
  access: string;
  secret: string;
}

/** The keys from the build's environment, or null unless both are set. */
export function archiveOrgKeys(env: Record<string, string | undefined>): ArchiveOrgKeys | null {
  const access = env.IA_ACCESS?.trim() ?? "";
  const secret = env.IA_SECRET?.trim() ?? "";
  return access === "" || secret === "" ? null : { access, secret };
}

const isArchiveOrg = (url: string): boolean => {
  const host = new URL(url).hostname;
  return host === "archive.org" || host.endsWith(".archive.org");
};

/** A signed download of an archive.org URL, the login kept across archive.org's own redirects. */
export async function signedDownload(url: string, keys: ArchiveOrgKeys, fetchFn: typeof fetch = fetch): Promise<Uint8Array> {
  let at = url;
  for (let hop = 0; hop < 10; hop += 1) {
    const headers: Record<string, string> = isArchiveOrg(at) ? { Authorization: `LOW ${keys.access}:${keys.secret}` } : {};
    const response = await fetchFn(at, { headers, redirect: "manual" });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location !== null) {
      at = new URL(location, at).toString();
      continue;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }
  throw new Error("too many redirects");
}
