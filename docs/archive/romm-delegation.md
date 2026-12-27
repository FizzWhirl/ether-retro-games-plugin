# Delegating to a real RomM instead of emulating it

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

The idea: the operator may already run a RomM server. Instead of reproducing its
API against our own catalogue, the adapter could forward Grout's calls to that
server and return its answers.

It is a serious option, so this is an honest evaluation rather than a defence of
the existing design.

## What it would delete

Grout's client surface is 30 routes, and we have the exact list from
`romm/endpoints.go` (recorded in [romm-api-surface.md](romm-api-surface.md)):

```
/api/heartbeat              /api/roms                  /api/saves
/api/config                 /api/roms/{id}             /api/saves/{id}/content
/api/platforms              /api/roms/by-hash          /api/devices
/api/platforms/{id}         /api/roms/identifiers      /api/sync/negotiate
/api/client-tokens/exchange /api/collections           /api/auth/device/init
/api/users/me               /api/firmware              ...
```

Forwarding them would delete, in one move: the DAT ingest, the identity and
verification pipeline, the availability index and gate, the artwork matcher, the
platform tables, multi-file assembly, and every route in `plugin.py`. That is most
of this repository. RomM would bring its own catalogue, its own metadata keys, its
own save sync, and its own achievements.

## What it costs

**1. The verification story moves to RomM, and we lose the ability to state it.**
The rule this project is built on — never serve unverified bytes — becomes "never
serve bytes RomM did not verify", which is a different and weaker claim, because
the plugin can no longer see which evidence backed a file. Every measurement in
[pipeline.md](pipeline.md) about what we verified and what we refused stops
applying.

**2. URLs point at RomM, so the client would bypass Ether.** RomM returns content,
save and cover URLs against its own host. A passthrough must rewrite all of them
to plugin routes, or Grout fetches straight from RomM and Ether is not in the path
at all. That rewrite layer is where the simplicity quietly evaporates: URL
rewriting across roms, saves, firmware, screenshots and streaming is more surface
than the routes it wraps.

**3. Two servers means two identities.** Grout pairs with the adapter using
`none_lan` ([ADR-0001](../adr/0001-adapter-authentication-strategy.md)). RomM needs
its own token, for its own users, with its own permissions. So the operator stores
RomM credentials in settings, and the plugin has to decide whether one service
token serves every viewer or whether viewers map to RomM accounts — a decision
with real consequences for saves and per-user progress.

**4. If RomM is already there, why install the plugin?** This is the question the
proposal has to answer, and grout makes it sharp: Grout could be pointed at RomM
directly. A passthrough only makes sense if Ether adds something — one library UI
alongside film and TV, Ether's own sources, BIOS and ticket handling, no second
server to expose. If the answer is "convenience for an operator who has both", that
is a weaker justification than the emulation's.

**5. It pins us to someone else's shapes with no ability to test.** Our tests stub
the network, so route shapes are asserted offline. Proxying means the shapes live
in a running server; a RomM release can change them and our suite stays green while
production breaks.

**6. The 10 MiB frontend cap still applies**, and proxying binary content through
the adapter body would hit it exactly as it would have before. Content has to go
through Ether's resolver either way.

## The middle ground, which is worth more than either extreme

Use a real RomM as an **optional metadata provider** rather than as the adapter.

RomM's API already answers `/api/roms/by-hash`, and its ROM objects carry the full
IGDB/ScreenScraper/LaunchBox result: summary, genres, developer, publisher,
players, ratings, screenshots, and `url_cover`. An operator who runs RomM has
already paid the credential cost, so we borrow the *answers* and never the keys.

That solves the exact problem the credential survey ran into: RomM bakes in its own
ScreenScraper and Hasheous credentials, and we will not ship any. Asking it
questions instead of re-deriving them is legitimate, requires no credential, and
fits the existing provider contract — one more unit behind the interface, enabled
by configuration.

Because we key on **hash**, this needs no title matching at all. The DAT gives us
the hash; RomM answers for that hash or does not.

## Recommendation

- **Keep the emulation as the default.** It is what makes the guarantee
  statable, and it is what works with no second server.
- **Add RomM-as-provider as an optional enrichment source**, behind the provider
  contract, keyed on hash. This is the highest-value piece of the delegation idea
  and costs the least.
- **Do not build a passthrough adapter.** The rewrite layer plus the dual identity
  plus an untestable shape is more work than the routes it saves, and it discards
  the one property this project claims.

## What would change this

If the goal were "run Ether's UI over an existing RomM library", a passthrough is
the right shape and none of the objections about verification matter, because
nobody is asking us to verify. That is a different product from this one, and it
should be a deliberate decision rather than a shortcut.

## Related

- [romm-api-surface.md](romm-api-surface.md) — the routes, and where they were verified.
- [source-delegation.md](source-delegation.md) — the same question asked of Ether's own sources.
- [metadata-sources.md](metadata-sources.md) — what each provider costs in credentials.
- [pipeline.md](pipeline.md) — the verification this would hand to someone else.
- [ADR-0002](../adr/0002-provider-agnosticism.md) — why providers are units behind a contract.
