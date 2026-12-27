# Client compatibility and RomM parity

Three checks, run by `.github/workflows/compat.yml` ([ADR-0080](../docs/adr/0080-client-compat-ci.md)):

| Check | What runs | Fails when |
| --- | --- | --- |
| Grout | Grout's own `romm` client and download planner (`compat/grout/*_test.go`, dropped into its packages) | a call errors, a reply decodes to empty fields, or a planned download is not a 200 with bytes |
| Argosy | Argosy's own `RomMApi.kt` and `*Models.kt` (with the `DiscNames.kt` they use), compiled with Moshi codegen, and its sync filters (`RomMSyncFilter.kt`, `RomMSiblingIdentity.kt`) (`compat/argosy`) | a call is refused, Moshi rejects a reply (a missing or null non-null field), or a sync filter keeps or drops a release of the fixture library other than the one it names |
| RomM parity | `compat/parity.ts` against `rommapp/romm:<ROMM_VERSION>` | a route the clients read answers a shape RomM does not, and the difference is not in `romm-parity-baseline.txt` |

All three talk to the plugin through `hosted/scripts/serve-fixture.ts`: the real request handler on
a memory host, with a small library imported from softlist XML and published, so ids, files, hashes
and downloads go through the same code an install runs. It stands in for Ether's proxy too: a client signs in through the pairing
routes, approved at once, and an uncredentialed request is 401, as on a token adapter. No client code is kept here: CI checks out
each client at the ref `clients.json` pins (Argosy is GPL-3; this repository is MIT).

Locally:

```bash
compat/serve.sh
```

```bash
compat/run-grout.sh <grout checkout> http://127.0.0.1:8790/romm
```

```bash
compat/run-argosy.sh <argosy checkout> http://127.0.0.1:8790/romm
```

Argosy needs JDK 17 and Gradle 8.9; the RomM parity needs Docker (`compat/romm/compose.yml`, then
`python3 compat/romm/provision.py` prints a token for `node compat/parity.ts`).

The latest Grout, Argosy and RomM releases run daily against the plugin. Releases newer than the pins
open one `client-release` pull request moving them (`clients.json`, `ROMM_VERSION`), a draft labelled
`client-breaks` when something fails, and Claude Code works on its branch
([ADR-0086](../docs/adr/0086-releases-adopted-by-pull-request.md)).

The parity baseline lists the known differences, one per line, exactly as `parity.ts` prints them.
A line it reports as fixed comes out of the baseline; a new one is either fixed in the plugin or,
when no client reads the field, added with a reason in the commit.
