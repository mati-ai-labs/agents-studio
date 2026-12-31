---
name: demo-video
description: >
  Record a ~30 s Playwright video of a UI change from your PR and attach it to
  your Paperclip issue. Use when a task changes UI and you want reviewers to see
  the flow working instead of reading a diff. Opt-in; never a required check.
metadata:
  role: pr_demo_video
  version: "1.0.0"
  compatibility: agents-studio repo, GitHub Actions workflow `pr-demo.yml`
---

# Demo video for a UI change

`.github/workflows/pr-demo.yml` boots the app (embedded PGlite, like e2e), runs
one `tests/demos/<name>.demo.ts` with 1280x720 video on, and uploads the `.webm`
as the `demo-video` artifact. It runs only when the PR carries the `demo-video`
label (or via `workflow_dispatch` with a `spec` path once the file is on
`master`). No secrets. Hard cap 60 s per demo.

## Steps

1. **Turn acceptance criteria into steps.** One spec per flow, 5-8 steps, about
   30 s. Each step = one user action plus a `caption(page, "...")` that says
   what the viewer is looking at.
2. **Write `tests/demos/<name>.demo.ts`.** Import `{ caption }` from
   `./caption`. Seed company/agents through the REST API (`request.post`) the
   way `tests/e2e/*.spec.ts` do. Stub anything that needs the internet or
   secrets with `page.route`. Read the UI code on your branch for selectors.
3. **Commit and push** the spec to your PR branch.
4. **Label the PR** (triggers the run):
   `gh pr edit <n> --add-label demo-video`. To re-run, remove and re-add it.
5. **Wait for the run**:
   `gh run list --workflow pr-demo.yml --branch <branch> -L 1`, then
   `gh run watch <run-id>`.
6. **Download**: `gh run download <run-id> -n demo-video -D "$PAPERCLIP_RUN_SCRATCH_DIR/demo"`.
7. **Watch it before you attach it** (extract a frame or two if you cannot play
   video). If the flow is cut off or blank, fix the spec and re-run.
8. **Attach to your issue** as `demo-<issue>.webm`:
   ```bash
   cp "$PAPERCLIP_RUN_SCRATCH_DIR"/demo/*.webm "$PAPERCLIP_RUN_SCRATCH_DIR/demo-LCH-123.webm"
   curl -sS -f -X POST "$API/api/companies/$PAPERCLIP_COMPANY_ID/issues/$PAPERCLIP_TASK_ID/attachments" \
     -H "Authorization: Bearer $PAPERCLIP_API_KEY" -H "X-Paperclip-Run-Id: $PAPERCLIP_RUN_ID" \
     -F "file=@$PAPERCLIP_RUN_SCRATCH_DIR/demo-LCH-123.webm;type=video/webm"
   ```

## Worked example: o11 kit install

`tests/demos/o11-kit-install.demo.ts` — Skills → `+` → paste the kit URL → kit
preview → pick the routine agent → Add. It seeds a company and an agent through
the API, stubs `kit-preview` and `skills/import` (the kit is on go.o11.ai), and
uses `caption()` before each beat. Copy it as a starting point.

## Rules

- Keep it under 60 s; the Playwright test timeout enforces that.
- Do not edit the lockfile or add secrets to a demo.
- A demo is evidence, not a test: do not make it a required check.
