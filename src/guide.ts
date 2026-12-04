/**
 * Instructions for AI agents (and people) who write documentation in a docsync project.
 * Printed by "docsync guide" and written as a Claude Code skill by "docsync agents",
 * so every agent reads the same rules whatever tool it runs in.
 */
/** Comment leader of the code example, kept out of line starts so docsync does not read it as a marker here. */
const C = '//';

export const GUIDE = `# Writing documentation in a docsync project

docsync keeps one piece of content identical, or deliberately reworded, in several places:
Markdown files and code comments. Each piece is a *unit*. Exactly one occurrence of a unit
is marked \`source\`; every other occurrence is a copy that docsync keeps in line with it.

## Before you write

Content that tends to be repeated should exist once and be linked everywhere else: install
steps, requirements and versions, environment variables, config options and defaults, CLI
usage, API contracts, limits, error codes.

1. Run \`docsync list --format json\` to see which units exist, and \`docsync show <unit>\` to
   read one.
2. If a unit already says what you need, link it instead of writing the text again:
   \`docsync insert <unit> <file>:<line>\`. This writes an exact copy with the right markers
   for that file type, before the given line (at the end of the file without a line).
   Add \`--mode derived\` when the copy must be worded differently (see below).
3. If you are about to put the same content in two or more places, make it a unit first
   (next section), then insert the copies.
4. Text that belongs in one place only needs no markers.

## Making a new unit

1. Write the content once, where it belongs (see "Which occurrence is the source").
2. Wrap those lines as the source: \`docsync mark <unit> <file>:<start>-<end> --source\`.
3. Add copies with \`docsync insert <unit> <file>:<line>\`.
4. Text that already repeats the unit somewhere else can be linked in place:
   \`docsync mark <unit> <file>:<start>-<end>\`. If it is an exact copy that differs from the
   source, the next \`docsync sync\` replaces it with the source text (the old text is kept
   in \`docsync log\`). Use \`--mode derived\` to keep its own wording.
5. Markers cannot go inside a Markdown code fence: a block holds whole fences. When only part
   of a fence is shared (say the build commands after platform-specific setup), split it into
   two fences first, then mark the shared one, fence lines included.

Unit ids are short, lowercase and named after the content, not the file: \`install\`,
\`env-vars\`, \`node-version\`, \`api-auth-header\`. Allowed characters: letters, digits, \`.\`,
\`_\`, \`-\`. One idea per unit; keep units small (a paragraph, a list, a table) so that a
change to one fact touches only what depends on it.

### Which occurrence is the source

- The most complete and most read version: usually the Markdown in \`docs/\` or \`README.md\`.
- A code comment is the source only when the text describes that code and the docs quote it,
  for example the options of a function or the fields of a config type.
- Never make a generated file, a changelog entry or a translation the source.

### exact or derived

- \`exact\` (the default): word for word. docsync rewrites the copy whenever the source changes.
  Prefer it whenever the same text reads well in both places.
- \`mode=derived\`: the same facts in other words, for example a one-line code comment that
  summarises a README section, or a translation. docsync cannot update it, so \`docsync check\`
  reports it when the source changes. Rewrite it to match the source, then run
  \`docsync accept <unit> <file>\`.

## Editing existing documentation

- Change the block marked \`source\`, never a copy: text between the markers of a copy is
  replaced on the next sync. \`docsync show <unit>\` tells you where the source is.
- After editing a source, run \`docsync sync\` to update the copies.
- Do not delete, rename or move markers unless you were asked to. To remove a copy, delete the
  whole block, both markers included.
- Some units are generated: \`docsync show <unit>\` gives their source as \`$ <command>\` (set in
  \`.docsync/config.json\`, for example a CLI's help output). Their copies follow what the command
  prints, so change the code that produces the text, rebuild if the command needs it, then run
  \`docsync sync\`. Never put \`source\` on a marker of a generated unit.
- To document something the code already prints (\`--help\`, a schema, a list of options), prefer
  a generated unit over a hand-written copy: ask the user before adding a command to the config,
  since every machine has to approve it.
- Some units are values: one fact (a version, a port, a limit) that \`.docsync/config.json\` finds
  with a regular expression in each file, often in package.json or CI files. Change the value
  only in its source file (\`docsync show <unit>\` names it) and run \`docsync sync\`. When you write
  a new sentence that states such a value, add it to \`units.<id>.value.uses\` with a pattern whose
  first capture group is the value, e.g. \`{"file": "docs/setup.md", "pattern": "Node\\\\.js (\\\\d+)"}\`.
  If \`docsync check\` says a pattern "matches nothing", a sentence was reworded: update the
  pattern to the new wording rather than deleting the use.

## Before you finish

1. \`docsync dupes <files you changed>\` lists passages in those files that also appear elsewhere
   without markers. Link each one (\`docsync mark\`), or leave it if the repetition is meant.
2. \`docsync sync\`, then \`docsync check\`: it must exit 0. A derived copy it reports needs a
   rewrite and \`docsync accept\`.
3. Do not run \`docsync sync --force\`, \`docsync sync --yes\` or \`docsync promote\` unless the user
   asked: they overwrite text or approve changes that a person is meant to review.

## Marker syntax

Prefer \`docsync insert\` and \`docsync mark\`, which write markers for you. By hand:

\`\`\`md
<!-- docsync:unit=install source -->
Requires Node.js 20 or newer.
<!-- /docsync -->
\`\`\`

\`\`\`ts
${C} docsync:unit=install
${C} Requires Node.js 20 or newer.
${C} /docsync
\`\`\`

Comments with \`//\`, \`#\`, \`--\`, \`/* */\` and JSDoc \` * \` lines work. Attributes: \`unit=<id>\`
(required), \`source\`, \`mode=exact|derived\`, \`trust=strict|balanced|auto\` (on the source only).
Markers inside a Markdown code fence are examples and are ignored.
`;

export const SKILL_PATH = '.claude/skills/docsync/SKILL.md';

/** Claude Code skill: loaded when the agent writes or edits docs, so CLAUDE.md can stay short. */
export const SKILL = `---
name: docsync
description: Rules for writing or editing documentation in this project, which keeps duplicated docs in sync with docsync. Use before writing or changing README or docs/ files, Markdown, or doc comments in code, and whenever you see docsync:unit markers.
---

<!-- Generated by "docsync agents"; run it again to update. Local edits are overwritten. -->

${GUIDE}`;
