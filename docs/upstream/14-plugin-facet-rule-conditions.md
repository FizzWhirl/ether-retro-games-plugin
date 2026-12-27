> Filed: [521](https://github.com/braedonsaunders/ether/issues/521) against v0.3.12.

---
labels: enhancement
---

> Follow-up to [#449](https://github.com/braedonsaunders/ether/issues/449), which shipped a Rules
> tab for plugin libraries with the vocabulary `year`, `released`, `rating`, `genre` and
> `language`. That covers a video library; it does not cover a kind whose facets are its own.

**A plugin can declare browse facets, but library Rules only accept Ether's built-in vocabulary.**
The Browse bar honours a kind's declared fields; the Rules tab — the one that narrows what is seen
downstream — offers a fixed list and rejects a plugin field:

```
"field": "browse:<declaredField>"   ->   unknown browse condition "<declaredField>"
```

So an operator cannot narrow a plugin library by anything the plugin declares unless it happens to
collide with a video field name. `genre` and `language` do; most facets do not.

## Why

The editor's list is hardcoded in the web client
(`web/src/pages/libraries/browser/RuleCondition.tsx`): `browseFields()` returns roughly sixty video
predicates — seasons, episodes, runtime minutes, certification, studio/network, popularity, vote
counts, "anime keyword", "kids genre".

Server-side, `internal/libraryfilter/filter.go` accepts a `browse:<key>` condition only when `<key>`
is a JSON field of `core.Filter`:

```go
key := strings.TrimPrefix(r.Field, "browse:")
valid := false
typ := reflect.TypeOf(f)
for i := 0; i < typ.NumField(); i++ {
        tag := strings.Split(typ.Field(i).Tag.Get("json"), ",")[0]
        if tag != "-" && tag != "" && tag != "group" && tag != "catalogueSources" && tag == key {
                valid = true
        }
}
if !valid {
        return condition{}, fmt.Errorf("unknown browse condition %q", key)
}
```

`core.Filter` is Ether's own catalogue filter, so a kind's declared field keys are not in it.

## Suggested fix

Accept a `browse:<key>` whose `<key>` is either a `core.Filter` field or a field the kind declares,
and render the declared fields alongside the built-in ones in the rule editor. The predicate
machinery already exists — a `browse:` condition becomes a `core.Filter`, and the kind declaration
is already available to the page because the Browse bar uses it.

The two engines would then agree: what a kind can facet on, it can also rule on.

## Notes

- Reproduced by declaring an indexed `string` field on a kind, seeing it in the Browse bar, and
  then trying to use it in a rule.
- Asking for equality only (`is` / `isNot`, which is what `browse:` conditions already support) is
  enough; the interesting cases are not ranges.
