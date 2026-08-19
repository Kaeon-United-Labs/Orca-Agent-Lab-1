# Orca Reach Agent

A monolithic Orca Agent implementing the base [Orca](https://github.com/Telos-Project/Orca)
task/note protocol plus [Orca Reach](./Orca-Reach.md) (long-horizon task decomposition and
checkpointing, and device execution conventions).

This implementation is deliberately coupled directly to MongoDB rather than mediated through
OmniQuery, and uses no APInt/Telos Origin machinery — both were judged too immature to build on
for now. Nothing about the design precludes swapping either in later; the log read/write surface
is isolated in `src/log.js` specifically to make that swap contained if and when it happens.

## Setup

```
npm install
cp .env.example .env   # fill in the required variables
npm start
```

Required environment variables (the process refuses to start if any are missing):

| Variable | Description |
|---|---|
| `NODE_ID` | Unique identifier for this node instance. |
| `MONGO_URL`, `MONGO_DB`, `MONGO_COLLECTION` | The shared event log. |
| `LLM_PROVIDER` | `anthropic` \| `openai` \| `gemini` \| `grok` |
| `LLM_MODEL`, `LLM_API_KEY` | Model and credentials for the chosen provider. |
| `UI_PASSWORD` | Password gating the frontend. |
| `TASK_TIMEOUT_MS` | Max execution time per task per claim, and the stuck-claim recovery window. |

Optional (defaults shown): `MAX_TASK_DEPTH=5`, `POLL_INTERVAL_MS=5000`, `PORT=3000`,
`LOCAL_DISK_ROOT=<cwd>`.

Device credentials (SSH key or password material) are referenced from device log entries by
environment variable name (`auth.ref`), not embedded in the log — set those variables too, named
however the registering task's prose specifies or however you choose when registering a device
directly.

## Architecture

```
src/
  config.js         env loading/validation
  db.js             MongoDB connection
  tags.js           orca/orca-* tag conventions
  log.js            append-only log read/write primitives
  taskState.js       state derivation (base 5 states + Reach's Blocked), depth computation
  devices.js          device entry resolution, self-registration, capability updates
  vsp.js               Virtual System Path parsing (local / device / http disks)
  decomposition.js      posting decomposition notes + child tasks
  execution.js            the LLM tool loop, resumption/checkpointing, aggregation
  agentLoop.js              polling, stuck-claim recovery, selection, claim race resolution
  tools/                    read_file/write_file/list_directory, run_command, http_request,
                             streaming, and the tool registry/dispatch given to the LLM
  llm/                      provider adapters (anthropic/openai/gemini) behind one interface
  server/                   Express app: password-gated frontend + log/task/note API
```

## Notable design points

- **Device entries are append-only, "latest wins."** Since the log can't be mutated, updating a
  device's verified status or capabilities means appending a new `orca-device` entry with the
  same ID; readers take the most recent entry with a matching ID as authoritative. This is the
  same pattern base Orca already uses to derive task state from notes, extended to devices.
- **Decomposition notes carry only rationale.** Child tasks are found by querying the log for
  tasks linked to the parent, so there's a single source of truth for the relationship.
- **Cross-task knowledge is a first-class tool capability, not an accident of what's linked to
  the current task.** `search_log` gives the model keyword search over the entire log (other
  tasks, general notes, device entries), and `append_log_entry` accepts `linkToTask: false` to
  write a durable, log-wide note discoverable by future tasks rather than one buried in the
  current task's own thread. A node also runs an automatic keyword search against the task's own
  content before execution begins, surfacing likely-relevant prior context up front so the model
  doesn't have to remember to look -- though it's a convenience default, not a substitute for the
  model searching further itself. Ephemeral notes are excluded from search by design (they're
  disposable detail, not durable knowledge). Entries a task appends mid-execution (a newly
  registered device, a finding it just recorded) are immediately visible to that same task's own
  later `search_log`/`get_task` calls, not just to the next poll cycle.
- **Aggregation reuses the normal claim/complete cycle.** No new lifecycle primitive — a node
  claiming an unblocked (all-children-complete) task synthesizes the children's outcomes instead
  of executing the original content.
- **Checkpointing bounds context growth across releases.** A resuming node reconstructs context
  from the task content plus its checkpoint/failure notes, not the full raw tool-call history.
- **One tool schema per capability, regardless of target.** `read_file`/`write_file` accept a
  Virtual System Path (local, `device-alias://`, or `http(s)://`); `run_command` takes an optional
  `on` device alias for local-vs-SSH. The model reasons about "did this succeed" identically
  either way.
- **Deployment invariants:** the claim-then-reread race check always runs regardless of whether
  concurrency is expected, and "local" storage resolution is pure configuration — nothing branches
  on whether the node believes itself to be solo or part of a pool.

## Known simplifications / follow-ups

- `log.fetchAll` reads the entire collection every poll. Fine at this implementation's target
  scale; a large deployment should switch to incremental reads plus a materialized state cache.
- `stream_open`/`stream_read` buffer to a local scratch file and survive task release/re-claim,
  but not a node process restart mid-stream — the background fetch dies with the process. A
  resuming node will see such a stream as `closed` and must reopen it.
- Cloud object storage as a VSP disk (for artifact persistence on parallel cloud deployments) is
  not yet implemented; `vsp.js` is structured so adding a disk type is a small, contained change.
- The ontology-derivation direction flagged in Orca Reach §2.6 is intentionally unimplemented here.
