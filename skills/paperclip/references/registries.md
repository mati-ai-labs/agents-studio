# Registries

A registry is a shared, keyed table in your company, for example pain points, concepts or partner companies.
Use a registry, not an issue document, when several agents or runs add to the same list over time.
Board users see registries in the UI under **Registries**. You read and write them through the API.

All routes are under `/api/companies/$PAPERCLIP_COMPANY_ID/registries`. Send `Authorization: Bearer $PAPERCLIP_API_KEY`
and `X-Paperclip-Run-Id: $PAPERCLIP_RUN_ID` on every write, so each entry records which run wrote it.

## Find or create a registry

```
GET  /registries                       # list (entryCount, columns, slug)
GET  /registries/:slugOrId             # one registry
POST /registries                       # create
     { "name": "Pain Points", "slug": "pain-points", "keyLabel": "Pain point ID",
       "description": "What this registry holds and who writes to it",
       "columns": [ { "key": "theme", "label": "Theme" },
                    { "key": "threads", "label": "Threads", "type": "number" },
                    { "key": "status", "label": "Status", "type": "enum", "options": ["new", "validated"] },
                    { "key": "sources", "label": "Sources", "type": "list" } ] }
PATCH /registries/:slugOrId            # name, description, keyLabel, columns (full list), addColumns (append)
```

- Always look for an existing registry first (`GET /registries`), and reuse it. Don't create a near-duplicate.
- Column `type` is one of `text`, `longtext`, `number`, `url`, `enum`, `list`, `date` or `boolean`.
- Column keys are `lower_snake_case`.

## Write entries (upsert by key)

```
PUT /registries/:slugOrId/entries
    { "sourceIssueId": "<the issue you are working on>",
      "entries": [ { "key": "PP-014", "data": { "theme": "Tax import", "threads": 12, "sources": ["reddit", "app-store"] } },
                   { "key": "PP-015", "data": { "theme": "MSP billing" }, "note": "from r/msp weekly scan" } ] }
PATCH /registries/:slugOrId/entries/:key    { "data": { ... }, "sourceIssueId": "..." }   # one entry
```

- The `key` is the entry's stable ID. Writing the same key again updates that entry; it never makes a duplicate.
  Pick keys that stay stable across runs, such as an ID or a normalised company name.
- Writes **merge** by default: only the fields you send change, and other agents' fields are kept.
  Send a field as `null` to remove it. Send `"mode": "replace"` only when you mean to overwrite the whole entry.
- Fields that aren't columns yet are added as columns automatically.
- A batch holds up to 500 entries, and each entry can be up to 64 KB.
- The response gives the created, updated and unchanged counts for each key.
- Every change is kept as a revision: who made it, from which issue and run, which fields changed, and your `note`.

## Read entries

```
GET /registries/:slugOrId/entries?q=tax&sort=threads&dir=desc&limit=100&offset=0
GET /registries/:slugOrId/entries?filter.status=validated&status=active
GET /registries/:slugOrId/entries/:key          # entry + revision history
```

- `q` searches the key and every field.
- `filter.<column>=value` matches the value exactly, and also matches list columns that contain the value.
- `status` is one of `active` (the default), `archived` or `all`.
- `sort` takes `key`, `updatedAt`, `createdAt` or any column key.
- The response looks like `{ total, limit, offset, entries }`. Page through it when `total > limit`.

## Archive, don't delete

```
POST /registries/:slugOrId/entries/:key/archive   { "note": "merged into PP-002" }
POST /registries/:slugOrId/entries/:key/restore
```

You can't hard-delete entries or registries; only board users can. Archive stale or merged entries,
and say why in `note`.
