<!-- BEGIN docsync instructions -->
## docsync

This project keeps duplicated documentation in sync with docsync. A block between a
`docsync:unit=<id>` marker and its `/docsync` marker (in Markdown or in a code comment)
is a linked copy of every other block with that unit id; the one marked `source` is the original.

- Editing: change the `source` block, never a copy, then run `docsync sync`.
  `docsync show <unit>` tells you where the source is.
- Writing: before writing install steps, requirements, config, environment variables, CLI or
  API usage, run `docsync list`. Reuse an existing unit with `docsync insert <unit> <file>:<line>`
  instead of retyping it. Content you put in two places becomes a unit
  (`docsync mark <unit> <file>:<start>-<end> --source`).
- Do not remove, rename or move markers unless asked to.
- Before finishing a task that touched docs or comments: run `docsync dupes <changed files>`,
  then `docsync check`, which must exit 0.
- Full rules (which copy is the source, exact or derived, unit names): run `docsync guide`.
<!-- END docsync instructions -->
