// Which archive formats Ether can stream a member out of, for a client.
//
// Shared by every provider that offers an archive member and by verification, which is why it is
// here rather than in one provider: a rule about what Ether's kindstream accepts is not a fact
// about archive.org.

/**
 * Ether's container format for a filename, or null when it cannot open it.
 *
 * Verified at the v0.3.14 tag in `internal/kindstream/container.go`: the format hint
 * accepts `""` (sniff), `rar`, `cbr`, `rar4`, `rar5`, `7z`, `cb7`, `zip`, `cbz` and
 * `epub`, and `listContainerMembers` handles only RAR, 7z and ZIP. **`tar` and `gzip`
 * hit `default` and are refused with `ErrUnsupported`** — so an archive this build can
 * open locally is not necessarily one Ether can open, and a source for it would
 * resolve and then fail during playback.
 *
 * Note the asymmetry with the plugin archive service: `archive.list`/`open`/`extract`
 * read all three formats for **us** (v0.3.12, #502), but streaming a member out of an
 * archive to a **client** still needs ZIP unless the member is stored. So this function
 * answers "can the client read a member of this archive", not "can we hash it".
 */
export function containerFormat(name: string): "zip" | "7z" | "rar" | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".zip") || lower.endsWith(".cbz") || lower.endsWith(".epub")) return "zip";
  if (lower.endsWith(".7z") || lower.endsWith(".cb7")) return "7z";
  if (lower.endsWith(".rar") || lower.endsWith(".cbr")) return "rar";
  return null;
}
