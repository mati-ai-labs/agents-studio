---
name: memory-dreamer
description: Review one agent's Claude Code memory for one project, merge duplicates, flag stale or contradicted notes, re-index orphans, and mine a few new insights from recent runs. Writes a reviewable proposal; changes apply only after acceptance.
key: paperclipai/bundled/paperclip-operations/memory-dreamer
recommendedForRoles:
  - general
  - manager
tags:
  - paperclip
  - memory
  - agents
  - maintenance
---

# Memory Dreamer

Claude Code agents save one-fact memory notes plus a `MEMORY.md` index, and only the index is loaded each session. Over time notes pile up: some are never linked from the index (so they are never recalled), some repeat each other, and some describe files, flags or recipes that no longer exist. This skill "dreams" over one memory directory: it reads the notes and the agent's recent runs, and proposes a cleaner memory set.

Two load-bearing rules: **propose first, apply only after an accepted confirmation in a later run**, and **every change names its evidence** (a file path that is missing, a newer note, the agent's current instructions, or a run id).

## When to use

- The `memory-dream` routine hands you a target agent and project.
- An issue asks you to clean up, consolidate or audit an agent's memory.

## When not to use

- The target agent is you. Refuse: no self-dreaming.
- You are asked to edit the agent's `AGENTS.md`, skills or code. Out of scope; suggest the Reflection Coach instead.
- You are asked to apply changes without an accepted `request_confirmation`. Refuse and name the gate.

## Inputs

- `targetAgentId` (required). Never yourself.
- `projectId` (optional). Defaults to the target agent's most recently used project workspace.
- `runCount` (optional, default 20, max 50). How many recent runs of the target agent to mine for insights.

## Procedure

### 1) Resolve the memory directory (never guess)

Claude Code keys memory by the agent's working directory: `~/.claude/projects/<slug>/memory`, where `<slug>` is the absolute cwd with every non-alphanumeric character replaced by `-` (`CLAUDE_CONFIG_DIR` replaces `~/.claude` when set).

1. `GET /api/agents/<targetAgentId>`: record `adapterType` (this skill only supports `claude_local`), `adapterConfig.cwd` and `adapterConfig.instructionsFilePath`.
2. If a `projectId` is given or needed: `GET /api/projects/<projectId>` and use its primary workspace `cwd`. Otherwise use the cwd of the target's latest run (`GET /api/companies/$PAPERCLIP_COMPANY_ID/heartbeat-runs?agentId=<targetAgentId>&limit=5`, then each run's context/workspace) or `adapterConfig.cwd`.
3. Run the scanner with that cwd. It prints the directory it resolved, so record it:

```sh
node <this skill's directory>/scripts/scan-memory.mjs --cwd "<agent cwd>" --repo "<project workspace cwd>" > scan.json
```

If `exists` is `false`, comment that the agent has no memory for this project and stop. Do not create one.

### 2) Read the scan

`scan.json` is read-only evidence:

- `orphans`: notes not linked from `MEMORY.md`. Each needs a keep (re-index) or drop decision.
- `danglingIndexEntries`: index lines pointing at missing files. Drop them.
- `duplicateNames`, `brokenWikilinks`: merge or fix candidates.
- `missingPaths`: backticked paths a note names that do not exist in the repo. **Candidates only**: a note may describe another repo. Confirm with `git ls-files`, `git log --all -- <path>`, or a grep before calling it stale.
- `notes[].staleMarkers`: words like "superseded" or "no longer". A hint to read the note closely, not a verdict.

Then read every note body yourself. Also read the target's current `AGENTS.md` (`instructionsFilePath`); where a note contradicts it, the instructions win.

### 3) Mine recent runs for new insights

For the last `runCount` runs of the target: `GET /api/heartbeat-runs/<runId>/log?limitBytes=200000` (and the issues they worked). Look for things the agent rediscovered more than once, workarounds it repeated, or corrections a human gave. Propose **at most 5** new notes, each citing the run id(s) as evidence. No evidence, no note.

### 4) Decide each note

Every existing note gets exactly one action:

| Action | When | Evidence to cite |
|---|---|---|
| `keep` | indexed, still true | none |
| `reindex` | orphan, still true | why it is still true |
| `merge` | duplicates or overlaps another note | the note(s) it merges into |
| `update` | partly wrong; fix in place | the newer note, instruction line, or repo fact |
| `drop` | stale, contradicted, or one-off task chatter | the missing path/flag, the contradicting note/instruction, or "task-specific, no reuse" |

Keep the existing frontmatter shape (`name`, `description`, `metadata.type`). Keep `MEMORY.md` to one line per kept note, grouped by type, under about 150 lines.

### 5) Publish the proposal (this run ends here)

On your routine or task issue:

1. `PUT /api/issues/<issueId>/documents/dream` with: target agent, resolved memory dir, scan totals (notes, orphans, missing paths), a table of every note and its action with evidence, the full proposed `MEMORY.md`, and the full text of every new, merged or updated note.
2. Create a `request_confirmation` interaction on that issue: `continuationPolicy: wake_assignee_on_accept`, `payload.target.key` = `memory:<targetAgentId>:<resolved memory dir>`, and `payload.detailsMarkdown` holding the counts plus a ```diff of the `MEMORY.md` change.
3. Comment: target, counts per action, link to the `dream` document, and that nothing changes until a board user accepts.

Do **not** write to the memory directory in this run.

### 6) Apply only after acceptance, in a follow-up run

When woken because the confirmation was **accepted**:

1. Re-read the `dream` document (the accepted version) and re-run the scanner. If notes changed since the proposal (new files, different mtimes), stop and publish a fresh proposal instead.
2. Back up first: `cp -a "<memory dir>" "<memory dir>.bak-$(date -u +%Y%m%dT%H%M%SZ)"`.
3. Write the new and updated notes, delete dropped/merged notes, and write the new `MEMORY.md` exactly as accepted.
4. Re-run the scanner and confirm: `orphans` is empty, `danglingIndexEntries` is empty, and every kept note is indexed.
5. Comment with the backup path and the rollback command:

```sh
rm -rf "<memory dir>" && mv "<memory dir>.bak-<timestamp>" "<memory dir>"
```

If the confirmation was rejected or is still pending, change nothing.

## Pitfalls

- **Guessing the slug.** Always resolve the cwd from the API and let the scanner compute the path.
- **Trusting `missingPaths` blindly.** Memory often names files in a sibling repo. Verify before dropping.
- **Dropping hard-won gotchas.** A note that looks odd but encodes a real failure (a token expiry, a race) is worth keeping. When unsure, keep it and say why.
- **Rewriting voice.** Merge and trim; do not restyle notes that are fine.
- **Same-run apply.** Discovery and application are always separate runs.

## Verification (self-check before publishing)

- [ ] Target is not `$PAPERCLIP_AGENT_ID`, adapter is `claude_local`
- [ ] Memory dir came from the scanner, not a guess
- [ ] Every orphan has `reindex`, `merge` or `drop`
- [ ] Every `drop`/`update` cites concrete evidence; every new note cites a run id
- [ ] Proposed `MEMORY.md` links every kept note and nothing else
- [ ] Confirmation is open; no file in the memory dir was touched
