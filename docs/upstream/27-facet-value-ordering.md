---
labels: enhancement
---

**Filed as [#555](https://github.com/braedonsaunders/ether/issues/555).**

**A library's filter values are ranked by count, and nothing can ask for alphabetical.** For a
library whose facets are labels — a platform list, a region list, a genre list — the list a person
sees is ordered by how many items carry each value, with the name only breaking ties.

## Where it comes from

`internal/pluginitems/browse.go`, `Service.Facets`:

```sql
SELECT f.v_text, COUNT(*) AS cnt
FROM plugin_item_fields f
JOIN plugin_items i ON i.item_ref = f.item_ref
WHERE i.library_id = ? AND f.field = ? AND f.v_text <> ''
GROUP BY f.v_text
ORDER BY cnt DESC, f.v_text ASC
LIMIT ?
```

The same shape is used for the level-scoped branch and for envelope facets (`year`, `rating`), so
this is the one ordering every facet list comes from.

## Measured

A hosted plugin library with 6,326 items across 30 platforms, `GET
/ether/api/libraries/3/facets/region`:

```
Japan (681), Europe (623), World (433), USA (391), Taiwan (115),
unknown (88), Germany (66), France (45), Korea (16), Brazil (13)
```

and `.../facets/platform`:

```
Atari 2600 (1589), Game Gear (822), Dreamcast (655), Atari 8-bit computer (462),
Commodore 64 (461), Commodore 128 (423), Arduboy (384), Arcade (307)
```

Both are correct by construction and both look arbitrary to a reader, because the eye expects an
alphabetical list of labels. "Most common first" is the right answer for a **numeric** facet
(`year`, `rating`) and the wrong one for a **categorical** facet, and the query cannot tell them
apart.

## Why a plugin cannot work around it

- Ordering is decided inside the host's SQL. The endpoint returns what it returns, and the console
  renders it.
- `KindField` has no ordering option: `key`, `type`, `label`, `indexed`, `enum`.
- `browse.sorts` sorts **items** (`title|added|released|year|rating|index`), not facet values.

So the only plugin-side workaround is to publish a contributed page that builds its own sorted
list, which means a second, non-native filter UI next to the working one. That is a bad trade for
what is a one-line ordering decision.

## Suggested fix

In order of preference:

1. **Alphabetical for text facets, count order kept for numeric ones.** The `type` is already
   declared on the field and the envelope facets are known to be numeric, so
   `ORDER BY` can be chosen per field without a new option:
   text → `f.v_text ASC`, numeric → `cnt DESC` (or value order).
2. **A query parameter**, `?order=name|count`, defaulting to today's behaviour. Cheap, and lets the
   console offer whichever it prefers per field.
3. **A declaration**, e.g. `mediaKinds[].fields[].facetOrder: "name" | "count"`, defaulting to
   `count`. Most explicit, most surface.

Whichever is chosen, `enum` fields are worth treating as ordered too: the declaration already lists
the values, and a filter in a different order than the manifest reads as a bug.

## Two related facts from the same query

- **`limit` defaults to 200 and caps at 500**, so a field with more distinct values than that shows
  a silently truncated list. `Facets` accepts `limit` already; the console would need to pass it, or
  the answer would need to say it was cut.
- The values themselves are the plugin's responsibility, not the host's. We contributed a literal
  `unknown` to that Region list by passing through `Country: Unknown` from our source, which reads
  as a defect in the library. That one is fixed on our side.
