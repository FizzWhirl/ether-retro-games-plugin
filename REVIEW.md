# Review instructions

@CODING_STANDARDS.md

- Report a fault with its file and line and the request or stored state that shows it. When one rule is
  broken in several places, report it once and name them all.
- Look hardest at what a client is told against what it gets (listings, sizes, downloads), stored
  records that outlive what they name, and new claims about Ether with no line in
  `docs/upstream/contract.md`.
- Skip `hosted/dist/`, files marked `GENERATED`, `docs/archive/`, and anything `npm run check` already
  fails on.
- At most five nits.
