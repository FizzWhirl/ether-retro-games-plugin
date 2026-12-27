# Hiding a long download from Grout and Argosy — 2026-11-28

**What happened next:** Ether merged the recommended wait the same day (ether#887), and the plugin
uses it ([ADR-0054](../adr/0054-downloads-wait-for-the-file.md)); the wait was then measured on the test
instance. The note below is as written before that.

A research note, not a decision. It asks how the plugin can hide a background fetch of 200 s to
25 minutes ([ADR-0049](../adr/0049-trust-r-roms-sets-by-name.md),
[ADR-0047](../adr/0047-every-indexer-on-every-platform.md)) from the two clients **without changing
either client**. Nothing was changed in the code. Nothing here was run on a device.

**Sources read** (source code only):

| Name used below | What | Version |
| --- | --- | --- |
| Grout | `github.com/rommapp/grout` | tag `v5.4.1.0`, commit `1484116` |
| gabagool | Grout's UI library, which owns its download widget | `v2.26.6`, as pinned in Grout's `go.mod` |
| Go | `net/http` | 1.27.4 as installed here; Grout's `go.mod` says `go 1.26.0`. The toolchain Grout's release is built with was not checked |
| Argosy | `github.com/rommapp/argosy-launcher` | `v3.1.1`, commit `98284e0`. `git diff v3.0.0-beta.10..v3.1.1` shows no change under `data/download/` or to `RomMApiFactory.kt`, so the same holds at the version [ADR-0026](../adr/0026-argosy-compatibility.md) read (`92f9f32`) |
| OkHttp | Argosy's HTTP client | 4.12.0 (`gradle/libs.versions.toml:18`), `RetryAndFollowUpInterceptor.kt` at tag `parent-4.12.0` |
| Ether | `github.com/braedonsaunders/ether` | the pin, `cca6a01` (`integration/0324`) |

Every claim is marked **[V]** verified in source at the file and line given, or **[U]** unverified.

## Summary

1. **Argosy already retries by itself.** A 503 on a ROM download is retried up to 30 times with
   backoff, and the queue shows "Retrying…". By its code it hides about 20 to 35 minutes today, with
   no change anywhere. This has not been seen on a device.
2. **Grout never retries, and fails on the first 503.** But it has no timeout on waiting for response
   headers: it waits up to its *Download Timeout* setting, 60 minutes by default.
3. **A hosted plugin cannot hold a connection open or drip bytes**, and an adapter route cannot start
   the prepare job. So no plugin-only change makes a long fetch seamless on Grout.
4. **The change that works for both clients is in Ether**: let the media route wait much longer than
   18 s before it answers. That is a request to the maintainer.

## 1. The path a download takes

- **[V]** The client asks `GET <prefix>/api/roms/{id}/content/{name}`. The adapter proxy authenticates
  and calls the plugin (`internal/plugins/frontendadapter/proxy.go:57-138`), with a 30 s deadline
  ([contract](../upstream/contract.md), `DeadlineFor`).
- **[V]** The plugin does no waiting and no readiness check there. It mints a ticket URL and answers
  302 (`hosted/src/romm/routes.ts:582-633`, `serveContent`).
- **[V]** The proxy relays `Location` outside the header allowlist, by its own rule
  (`frontendadapter/headers.go:176-208`, `copyRedirect`): status 301, 302, 303, 307 or 308; a
  root-relative path; no scheme, host or user; no query key named like a credential (`token`,
  `api_key`, `password`, …). **A redirect back to the adapter's own route passes this rule**, and a
  query such as `?hop=3` is allowed and reaches the plugin (`proxy.go:92`, `pluginQuery`).
- **[V]** The client follows to `/ether/v1/kind-media/<ticket>`
  (`frontendadapter/media.go:67-142`). `ServeGrant` opens the item through `resolver.OpenKind`
  (`internal/app/frontend_adapter.go:617-637`).
- **[V]** The open is a "play", so it waits for the resolve. Ether calls the plugin's resolve; a
  `{pending, job}` reply starts the job and is polled for 25 s in total
  (`internal/plugins/pending.go:17`, `:55-163`). The shared resolve ("flight") repeats that for up to
  55 s (`adapters/kindresolver_wait.go:18`, `kindresolver_flight.go:63-109`).
- **[V]** The HTTP request itself waits only **18 s** (`DefaultKindPreparingWait`,
  `kindresolver_wait.go:16`; wired as a constant at `internal/app/plugins.go:510`;
  `kindresolver_flight.go:126-144`). Then `ServeGrant` writes the 503 through
  `frontend.WritePlaybackPending` (`media.go:127-130`,
  `internal/frontend/playback_pending.go:69-79`). **No byte of a 200 has been sent**: the 503 is
  written before `h.serve`.
- **[V]** The 503 is one of three:
  - `preparation_pending`, `Retry-After: 2`, when the 18 s ran out and the resolve is still running
    (`playback_pending.go:44-45`);
  - `preparing`, `Retry-After` from the plugin's `retryInMs`, 1 to 60 s
    (`playback_pending.go:42-43`, `internal/core/types.go:379-411`);
  - `source_unavailable`, with **no** `Retry-After`, for a retry that arrives after the 55 s flight
    ended and within 30 s of it (`kindresolver_flight.go:105-107`, `:178-183`; `media.go:178-179`).
- **[U]** Which of the three a client sees first, and when. The docs say "25 s"; the source says the
  first answer comes at about 18 s. Not measured at this pin.

### What the plugin can and cannot do from its adapter route

- **[V] It can check readiness cheaply.** The checks the resolve uses are KV and cache reads on the
  same host API: `setState` for a zipped set (`hosted/src/routes/kinds.ts:234-264`) and
  `answerFromVerified` for one file (`hosted/src/intake/resolve.ts:389`).
- **[U]** Those two cover only files that need a verified blob. A file that streams straight from a
  source is "ready" with no blob. Telling the two apart from the adapter route means running the
  resolve logic there. Not designed or measured.
- **[V] It cannot start the prepare job.** Ether starts a job from three places only: an action
  (`internal/plugins/http.go:1222`), a scheduled call (`events.go:477`) and a pending resolve
  (`pending.go:169`). The host API has no job call (the `case` list in `internal/plugins/hosted.go`,
  lines 424-786). The shortest schedule is 15 minutes (contract).
- **[V] It cannot stream, stall or drip a body.** Only remote runtimes implement `CallStream`
  (`internal/plugins/remote/tunnel.go:409`, `factory.go:206`, `url.go:364`). For a hosted plugin the
  proxy falls back to one buffered reply of at most 10 MiB (`proxy.go:253-278`,
  `frontendadapter/adapter.go:61`), written after the route returns.
- **[V] Ether itself could hold a response open.** Its listeners set no write timeout
  (`internal/app/frontdoor.go:162-167`, `:317-318`; `frontend_listeners.go:168`).

## 2. Grout v5.4.1.0

The download is gabagool's `DownloadManager`, called from `ui/download.go:118-123`.

| Question | Finding |
| --- | --- |
| HTTP client | **[V]** Go `net/http`, one new client per file: `http.Client{Timeout: job.timeout, Transport: <clone of DefaultTransport>}` (gabagool `pkg/gabagool/download.go:389-407`) |
| Overall timeout | **[V]** `Config.DownloadTimeout`: **60 minutes by default** (`settings/config.go:147-149`), 15 to 120 minutes in settings (`ui/advanced_settings.go:191-202`). It covers connecting, every redirect and reading the body (Go `client.go:92-96`) |
| Connect timeout | **[V]** 30 s dial, 10 s TLS (Go `transport.go:47-58`) |
| Wait for headers, idle | **[V]** **None.** `ResponseHeaderTimeout` is not set (zero means no limit, Go `transport.go:231-235`). Nothing bounds a silent connection except the overall timeout |
| Redirects | **[V]** No `CheckRedirect`, so Go's default: **10 redirects, 11 requests** (Go `client.go:845-850`). There is no loop detection, so the same URL, or the same URL with a changed query, is followed. `Authorization` is kept on the same host (Go `client.go:1017-1039`) |
| 503 | **[V]** Any status but 200 fails the file at once: `bad status: 503 Service Unavailable` (`download.go:416-420`). `Retry-After` is not read |
| Automatic retry | **[V]** None, in the widget or around it. The queue only starts the next file (`download.go:309-339`); `ui/download.go:136-140` logs and deletes |
| Headers, then a stall or a slow drip | **[V]** Tolerated until the overall timeout. The body is one `io.Copy` (`download.go:456-460`) |
| On failure | **[V]** Red "Download Failed!" until a button is pressed (`download.go:521-527`, `:229-230`). For a non-200 no file is created (`os.Create` comes after the status check, `:424`). A file cut off part-way is deleted (`ui/download.go:136-140`) |
| Size or hash check | **[V]** None. `Content-Length` only drives the progress bar (`download.go:422`, `:440-442`). No code in `ui/download.go` or `download/plan.go` compares size or hash with the API. A short body that ends cleanly would be kept as a good file |

## 3. Argosy v3.1.1

The download is `DownloadManager` → `DownloadTransferRunner` → `ResumableTransfer`
(`app/src/main/kotlin/com/nendo/argosy/data/download/`).

| Question | Finding |
| --- | --- |
| HTTP client | **[V]** Retrofit over OkHttp 4.12.0 (`data/remote/romm/RomMApiFactory.kt:65-83`) |
| Timeouts | **[V]** Connect 30 s. Read and write 60 s, raised to **900 s** for any path containing `/content` (`RomMApiFactory.kt:17-19`, `:54-63`). No overall call timeout (`:73`, `callTimeout(0)`) |
| Redirects | **[V]** OkHttp's default: **20 follow-ups, 21 requests**, then `ProtocolException("Too many follow-up requests")` (`RetryAndFollowUpInterceptor.kt:126-128`, `:349`). No loop detection. `Authorization` is kept on the same host (`:326-328`). **[U]** that the 900 s read timeout carries over to the redirected request; if not, 60 s applies, which still exceeds Ether's 18 s |
| 503 | **[V]** **Retryable.** 408, 429, 500, 502, 503, 504 and 524 return `Retryable("HTTP <code>", Retry-After)` (`transfer/ResumableTransfer.kt:80-81`). Any other non-200/206 status is permanent (`:82`), so a 409 `no_source` or a 501 ends the download |
| `Retry-After` | **[V]** Read, in seconds or as an HTTP date, capped at 15 minutes, and used as a floor under the backoff (`transfer/DownloadRetryPolicy.kt:13-36`) |
| Automatic retry | **[V]** **Up to 30 consecutive retries** (`DownloadTransferRunner.kt:131-141`, `:186`). Backoff 1, 2, 4, 8, 16, 32 s, then 60 s, each ±20% and capped at 60 s. The count returns to 0 after 1 MiB of progress (`:109-116`). The count and the next time are stored in the queue row, so a restart continues (`DownloadManager.kt:1245-1256`, `:1343`). A network error or a read timeout is retryable too (`ResumableTransfer.kt:243-249`) |
| During the wait | **[V]** State `RETRYING`, shown as "Retrying…" (`DownloadTransferRunner.kt:65-69`; `res/values/strings_collections.xml:315-319`) |
| Redirect cap reached | **[V]** `ProtocolException` is **permanent**, "invalid response", and is not retried (`ResumableTransfer.kt:66-71`) |
| Headers, then a stall or a drip | **[V]** A stall is tolerated for 900 s per read, then it is a retryable failure. A drip resets that timer at each byte and nothing bounds the whole call |
| Response it refuses | **[V]** `Content-Type: text/html`; a 200 with neither `Content-Length` nor chunked framing on HTTP/1; more bytes than declared (`transfer/TransferHeaders.kt:32-66`, `ResumableTransfer.kt:182-185`). Fewer bytes than declared is retryable (`:208`) |
| On final failure | **[V]** State `FAILED`, an error sound, and the reason shown. After 30 retries the reason is the raw text "HTTP 503" (`DownloadTransferRunner.kt:132-135`, `DownloadManager.kt:588-594`, `ui/common/DownloadFailureReasonUi.kt:38-39`). The item can be retried by hand (`DownloadManager.kt:2110-2125`). **[U]** whether a partial `.tmp` is kept after a permanent failure |
| Size or hash check | **[V]** Received bytes against `Content-Length`; a digest only when the response carries `Content-MD5`, `Digest`, `Repr-Digest` or `Content-Digest` (`transfer/TransferChecksums.kt:66-87`); at least 1,024 bytes (`DownloadManager.kt:134`, `:1283`); a `.zip` or a set must open as a ZIP (`ResumableTransfer.kt:213-217`). The size the API listed is not compared: the total is replaced by the bytes received (`DownloadManager.kt:1290`). No comparison with the API's hashes was found |

**How long Argosy hides today.** One download is 31 requests and 30 waits.

- The waits sum to about 1,200 to 1,520 s: (1+2+4+8+16+32) s ±20%, then 24 waits of 48 to 60 s.
  `Retry-After: 2` only lifts the first two.
- Each request takes up to 18 s at Ether, so the requests add 0 to 558 s.
- Total: **about 20 to 35 minutes**, then "HTTP 503" and a manual retry, which starts a new count.

This covers the 200 s case with room to spare. The 25-minute case sits at the edge.

## 4. The options

### A. A redirect loop in the plugin's content route

The route would check readiness, wait up to its deadline, and answer 302 to itself with a hop count,
or 302 to the ticket URL when ready.

- **Ether relays it. [V]** (`copyRedirect`, above.)
- **Both clients follow it. [V]** Neither detects a loop.
- **The cap is Grout's.** One of its 10 redirects is the ticket URL. That leaves 9 self-redirects,
  so 10 requests to the plugin. At 25 s each, plus Ether's 18 s: **about 270 s on Grout**. That barely
  covers the 200 s case and is a ninth of the 25-minute one.
- **On Argosy** the loop must stop by itself before the 20th redirect. Reaching OkHttp's cap is a
  permanent failure, worse than today **[V]**. Capped at 9, each of Argosy's 31 attempts would hide
  about 270 s: roughly 2.7 hours in total (computed).
- **It does not work as it stands, because nothing starts the job. [V]** The job starts only when
  the client reaches Ether's media route. A loop that waits before that waits for work nobody began.
  Ways round it:
  - *Ether lets an adapter reply, or a host call, start a resolver job.* A request to the maintainer.
  - *The plugin fetches its own ticket URL* to trigger the resolve. `frontend.streamURL` takes
    `absolute` (`internal/plugins/hosted.go:622-649`), and an owner-approved operator host may be a
    LAN or loopback address (`internal/plugins/operator_hosts.go:128-135`). **[U]**: not read to the
    end, needs the owner to approve Ether's own address, and has Ether call the plugin while the
    plugin waits on Ether.
  - *The route downloads in 25 s slices itself* with `http.fetchToCache({resume: true})`. **[U]**:
    it repeats the job's work on a second path, against
    [ADR-0017](../adr/0017-one-long-job-call-at-a-time.md).
- **[U]** How a hosted route waits 25 s, and what it costs. Grout runs three downloads at once
  (gabagool `download.go:154`), and each waiting hop holds a plugin instance.
- **A fetch that fails:** the last hop reaches Ether's 503 or 409. Grout shows "Download Failed!",
  with no file. Argosy retries a 503 and stops on a 409.
- **Needs an Ether change:** yes, in practice (a way to start the job).

### B. Ether holds the connection open longer

Ether's media route would wait far longer than 18 s before answering, for a download that asks for it.

- **Grout: works as its code stands. [V]** It waits for headers with no limit but *Download Timeout*.
  Hidden wait: 60 minutes by default, less the transfer itself; 15 to 120 by setting. The screen
  shows the file's name over an empty progress bar, and Y cancels.
- **Argosy: works as its code stands. [V]** Each attempt waits 900 s for headers, then counts as one
  retryable failure. 31 attempts: over 7 hours (computed). The 15-minute steps show as "Retrying…".
- **Needs an Ether change: yes.** The 18 s is a constant (`plugins.go:510`) and the flight ends at
  55 s. The request would be a longer wait for adapter media opens, per plugin or per ticket.
- **A fetch that fails:** Ether still answers before any byte, so nothing changes. 409 `no_source`:
  Grout "Download Failed!", no file; Argosy a permanent HTTP error. A 503 at the end of the hold:
  Grout fails, Argosy retries.
- **[U]** Whether a handheld's Wi-Fi, or a reverse proxy in front of Ether, keeps a silent connection
  open for many minutes. nginx's default read timeout is 60 s.

### C. Headers first, then a stall or a drip

- **A hosted plugin cannot do it. [V]** (No streaming reply, above.)
- **Ether could**, with a change: answer 200 with `Content-Length` from the catalogue's size, then
  send bytes when the file arrives.
- **A stored ZIP ([ADR-0016](../adr/0016-multi-file-sets-as-stored-zip.md)) has honest filler.** Its
  first local header is known before any disc is fetched, and so is the archive's length. A single
  file has none: its first byte is the game's first byte. A 200 with a length and no body yet is
  still valid for both.
- **Today the opposite is deliberate. [V]** Part 0 answers pending until every disc is verified, so
  that the 503 comes before a byte (ADR-0016, addendum of 2026-11-19). When a disc was pending
  mid-stream, Ether ended the body there.
- **Tolerance:** Grout, the overall timeout (60 minutes). Argosy, 900 s per silent read, then a retry
  that resumes with `Range` if the ETag is unchanged; unlimited while bytes drip **[V]**.
- **A fetch that fails after the 200 is the cost.** The status can no longer say why.
  - Grout: with `Content-Length` sent, a cut-off body is an error and the partial file is deleted.
    Without it, a short body is kept as a finished game **[V]** (no size check).
  - Argosy: a cut-off body is retried 30 times, then "Truncated response".
  - A source that does not exist would look like a stalled download for the whole wait, where today
    it is a 409 at once.
- **Needs an Ether change:** yes, and a larger one than B.

### D. Preparing ahead of the request

- **[V]** An adapter route cannot start a job, so a browse or a detail request cannot begin a
  preparation. The plugin-only route is a KV queue that a scheduled call drains, at most 15 minutes
  later.
- **[U]** Whether either client sends a request that reliably comes before a download.
- **[V]** Prepared files live in a 2 GiB namespace, least recently opened evicted first (contract),
  so little can be kept ahead.
- It shortens some waits and hides none. Needs no Ether change, or the same job-start request as A.

### E. Lean on what Argosy already does

- **Works today, by its source. [V]** No change to the plugin or to Ether. About 20 to 35 minutes.
- **What the plugin must keep true:** every "not yet" answer is a 503, or 500/502/504/429/408. A 409,
  404 or 501 during preparation ends Argosy's download for good **[V]**. Note the six-hour 409 for a
  set with an unprovable disc ([romm-api.md](../romm-api.md#downloads)): correct, but permanent on
  Argosy.
- **A plugin 503 loses its `Retry-After`. [V]** (The proxy's allowlist, `headers.go:46-56`.) Ether's
  own 503 keeps it. Relaying it would let the plugin stretch Argosy's waits to 15 minutes each, but
  that is an Ether change and only helps Argosy.
- **Nothing equivalent exists in Grout. [V]**

## Recommendation

1. **Ask Ether for option B**: a longer wait on the media route for an adapter download. It is the
   only option that both clients tolerate as their code stands, that hides the measured waits on
   both (60 minutes on Grout by default, hours on Argosy), and that keeps failures reported by status
   before any byte. Draft it in `docs/upstream/` and record it in the contract before any code
   relies on it.
2. **Change nothing for Argosy until a device test.** Its code says it already rides out about
   20 to 35 minutes. Check that no "not yet" path in the plugin answers anything but a 503.
3. **Do not build the redirect loop (A) on its own.** Without a way to start the job it hides
   nothing, and with one it hides about 270 s on Grout. It is a fallback only if the maintainer
   offers a job start but not a longer wait.
4. **Do not pursue C.** It moves failures after the 200, and Grout checks no size or hash.

## Open questions only a device can settle

1. Does Argosy, at the installed version, show "Retrying…" and finish by itself after a long
   preparation? The retry code is the same at `v3.0.0-beta.10` and `v3.1.1`.
2. What does a client see from Ether at this pin, and when: `preparation_pending` at 18 s, then
   `source_unavailable` after 55 s, or `preparing` at 25 s?
3. Does Grout on the handheld keep a connection with no response open for 5, 25 and 60 minutes? Does
   the device sleep, or its Wi-Fi drop it?
4. Is there a reverse proxy between the device and Ether, and what is its read timeout?
5. Does Grout's release build follow 10 redirects back to the same route with its `Authorization`
   kept? `tools/grout-validation` against a looping test route would show it.
6. For a redirect loop only: can a hosted adapter route wait 25 s, and what do three of them at once
   do to the plugin's instance pool?
7. After Argosy's 30 retries run out, does pressing retry resume cleanly, and is a `.tmp` left?
