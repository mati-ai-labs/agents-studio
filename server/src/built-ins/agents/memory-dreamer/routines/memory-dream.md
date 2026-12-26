---
routineKey: memory-dream
title: Dream over one agent's memory and propose a clean-up
description: Bounded memory review for one agent and one project that produces a clean-up proposal only. Never changes a memory file without an accepted confirmation, a dated backup, and a separate follow-up run.
assigneeRef:
  resourceKind: agent
  resourceKey: memory-dreamer
status: paused
priority: low
concurrencyPolicy: skip_if_active
catchUpPolicy: skip_missed
variables:
  - name: targetAgentId
    label: Target agent id (blank = pick one)
    type: text
    defaultValue: ""
    required: false
    options: []
  - name: projectId
    label: Project id (blank = agent's latest project)
    type: text
    defaultValue: ""
    required: false
    options: []
  - name: runCount
    label: Recent runs to mine
    type: number
    defaultValue: 20
    required: true
    options: []
triggers:
  - kind: schedule
    label: Nightly memory dream
    enabled: false
    cronExpression: "0 3 * * *"
    timezone: UTC
issueTemplate:
  surfaceVisibility: normal
---

# Memory dream

This routine is **paused by default** and spends no tokens until an operator enables its schedule or triggers a manual run. When it runs, it produces a proposal only.

## What this run must do

1. Target agent `{{targetAgentId}}`, project `{{projectId}}`. Refuse if the target is you.
   - Blank target: pick one non-terminated `claude_local` agent (not you) whose memory was dreamed longest ago, judging by your earlier `memory-dream` issues; break ties by most runs in the last 7 days.
   - Blank project: use the target's most recent project workspace.
2. Run the `memory-dreamer` skill: resolve the memory directory with its scanner, read every note and the target's current AGENTS.md, and mine the last `{{runCount}}` runs for new insights.
3. Publish a `dream` document and a `request_confirmation` interaction on this issue. Do not touch the memory directory.

## Hard limits for this routine

- Proposal-only. Memory files change only in a separate run after the confirmation is accepted, and only after a dated backup.
- One agent and one project per run. Company-scoped reads only.
- Every drop or update cites evidence; every new note cites a run id; at most 5 new notes.

## Output

One routine issue holding the `dream` document, an open confirmation, and a summary comment: target agent, memory directory, note count, orphans, counts per action, and the next-step owner.
