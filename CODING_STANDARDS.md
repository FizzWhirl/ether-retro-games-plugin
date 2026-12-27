# Coding standards

Read at review, not while writing. Each rule is a judgement call a script cannot make; what a
script can check is in `cd hosted && npm run check` (types, import direction, documented KV keys,
code named in the contract and the living docs, the status page's version, the limits the manifest
asks, locale formatting the guest lacks, the bundle, the tests) and is not repeated here. Each rule names the fault that earned it.

## What a client is told must be what it gets

- **A listing offers only what the content route can serve.** If an entry's download can stop
  being servable (a source refused, a cached file evicted), the listing must stop offering it in
  the same step. *A refused disc stayed listed for six hours with nothing behind it.*
- **A size told to a client is the size of the bytes served.** Where two copies of different sizes
  can answer one request, serve only the one whose size was declared. *Argosy refuses a disc
  download smaller than declared.*
- **Check the shape against both clients.** Argosy and Grout want opposite things from the same
  game; `docs/client-landscape.md` says which. A change to a payload or a download names the row
  it relies on.

## Remembered state

- **A remembered refusal has a fallback, or is not remembered.** Before storing "this failed, do
  not retry for N hours", say what the request gets meanwhile. A failure that may pass (a fetch
  error) is tried again; only a verdict about the content is kept.
- **A record that names a cached file is checked before it is believed.** The library cache evicts
  by last open; KV does not. Read one byte, and forget the record when it is gone. *The BIOS pack
  was evicted and 336 files were still listed as present.*
- **A stored record's change detector compares what matters.** A length or a count is not one.

## Host behaviour

- **A claim about Ether in a comment has a line in `docs/upstream/contract.md`**, naming the file
  it was read in at the pin (AGENTS.md, "Upstream assumptions").
- **A test that depends on the host refusing something proves the test host refuses it.** The
  memory host is more forgiving than Ether; when a live fault passes the tests, the fix includes
  making the memory host behave as Ether did. *`archive.list` accepted a ZIP Ether refuses.*

## Module shape

- **A route file routes.** Work that a route calls and a test could call without the route belongs
  in `intake/` or `sources/`.
- **One rule, one place.** A rule two modules apply (which files are a disc's, how a ticket scope
  is spelled, which release the owner prefers) is a function both import, not two copies kept in
  step by a comment. A judgement that answers a rule's question in another form (does this release
  suit the owner?) is built from that rule's parts, and a test shows the two agree. Before writing a
  rule, search for the question it answers: a second copy is usually already there under another
  name. *A themed-shelf filter re-ruled 1G1R and let a preferred region outrank the owner's language.
  Which files are a disc's was defined in four places, each a little different, until
  `sources/disc-files.ts` gathered them.*

## Sources and refusals

- **Never judge by one debrid.** TorBox is the debrid the test instance has, not the one every owner
  has. Its limits, its cache or its torrent cap are never a reason, in code or in a doc, to skip a
  source, rank it lower or call a game unservable: rank by trust and speed. A play that failed through
  TorBox is a note about the test instance, not a finding about the source. *TorBox's limits were
  written up as reasons until the docs were made debrid-agnostic.*
- **A refusal names its reason.** A rule that refuses a format, a set or a host says why in its
  comment, and whether the limit is real (the host, a client or its emulator cannot do it, cited) or
  self-imposed (a choice the code made). A self-imposed limit reads as one, so the next reader can
  question it. *One audit found WBFS, TOSEC's ISOs, DOS and PSP's CHDs refused by self-imposed rules
  that read like real limits.*

## What a diff has to say for itself

- **An existing test changed to stay green names the behaviour that changed.** When a diff edits an
  old test's fixture or expectation, it says what the code now does differently and why the old
  answer was wrong. If it cannot, the code is wrong, not the test. *A limit raised in one fixture
  hid that a trusted set's smaller copy was now refused.*
- **A comment names the constant, not its figure.** "Two hours", "8 GiB" or an issue number written
  beside the code outlives the change that moves it; the name is found by a search and the figure
  is not. A measurement keeps its date and its figures. *Two reviews of one change were mostly
  stale "2 h" and "8 GiB".*
