# Orca Agent

A monolithic Node.js application that monitors a shared MongoDB event log and autonomously acts on tasks recorded therein, persisting all state and communication back to the same append-only log. Implements the Orca Agent specification, including the section 2.7 implementation addendum.

## Quick start

```bash
npm install
cp .env.example .env   # fill in every variable
npm start
```

The node fails to start with a descriptive error if any required variable is missing or empty, or if `LLM_PROVIDER` is unrecognized. The frontend is served at `http://localhost:3000` (override with `PORT`).

## Configuration (`.env`)

| Variable | Description |
|---|---|
| `NODE_ID` | Unique identifier for the node |
| `MONGO_URL` | MongoDB connection URL |
| `MONGO_DB` | Database name |
| `MONGO_COLLECTION` | Collection used as the event log |
| `LLM_PROVIDER` | `anthropic`, `openai`, `gemini`, or `grok` |
| `LLM_MODEL` | Model name for that provider |
| `LLM_API_KEY` | API key for the provider |
| `UI_PASSWORD` | Password gating the frontend |
| `TASK_TIMEOUT_MS` | Max execution time per task; also the stuck-claim threshold |
| `PORT` *(optional)* | HTTP port, default 3000 |
| `JWT_SECRET` *(optional)* | Session signing secret; random per boot if unset (sessions then reset on restart) |

## Architecture

```
src/
  index.js      entry point: config → Mongo → server + agent loop
  config.js     .env loading and validation (2.6)
  log.js        append-only AEF collection access (2.1)
  state.js      pure task-state derivation, selection, claim resolution (2.2, 2.3.4, 2.7.4)
  agent.js      5s poll loop, claiming, stuck-claim recovery, outcome notes (2.3, 2.7)
  executor.js   LLM tool loop, the four tools, timeout handling (2.7.5–2.7.7)
  server.js     Express frontend: JWT-cookie auth, log view, submissions (2.5)
  llm/          provider adapters behind one normalized interface (2.7.2)
public/         vanilla HTML/CSS/JS console — no build step (2.5.1)
test/           node:test suites for state logic and the agent loop
```

### Lifecycle of a task

1. **Poll** — every 5 seconds the node reads the whole log and derives every task's state with pure logic (no LLM).
2. **Recover** — any live claim older than `TASK_TIMEOUT_MS` gets a release note so the task becomes claimable again (2.7.11).
3. **Select** — the oldest unclaimed (or released) task by insertion order.
4. **Claim** — append a claim note, re-read the log, and proceed only if our claim is the live one; otherwise append a courtesy release and stand down. The LLM is never invoked before this point.
5. **Execute** — run the model in a tool loop with `read_file`, `write_file`, `run_shell_command`, and `append_log_entry`, racing against the hard timeout.
6. **Report** — append a completion or failure note. The model must end with an explicit `OUTCOME: SUCCESS` / `OUTCOME: FAILURE` line; anything else is recorded as failure rather than assumed success.

### State-derivation rules

The spec says the most recent authoritative note defines a task's state, and separately that nodes may not complete/fail tasks they don't hold. To keep both true simultaneously, notes are replayed in log order with a tracked claim holder:

- a **claim** takes effect only when the task is unclaimed or released — the earliest claim in a round wins (2.3.4);
- **completion**/**failure** take effect only from the current holder (2.4);
- a **release** takes effect from the holder, *or* from any node when the release note links the holder's claim note — which is how stuck-claim recovery releases another node's stale claim without letting a losing claimant's courtesy release disturb a live claim.

### LLM adapters

Each provider is a discrete module exporting `complete(messages, tools)`, an async generator of normalized `text`, `tool_call`, and `done` events. Grok reuses the OpenAI adapter pointed at `https://api.x.ai/v1`. No provider-specific logic exists outside `src/llm/`.

### Frontend

Static vanilla HTML/CSS/JS, no toolchain. Login is required before any log data is served or any submission accepted; sessions are signed JWTs in HttpOnly cookies, validated server-side — the password never persists client-side. The console polls `/api/tasks` every 5 seconds and re-renders in place (no page reloads), showing each task's content, derived state, author/timestamp, and its linked notes in log order. Operator submissions (New Task, New Note) are attributed to `human-operator`.

## Tests

```bash
npm test
```

Covers the state machine (claim races, holder-only outcomes, third-party recovery releases, selection order) and the agent loop end-to-end against an in-memory log with a stubbed LLM (claim → tools → completion, lost races, timeouts, stuck-claim recovery).

## Multi-node use

Run additional nodes against the same collection with distinct `NODE_ID`s. Coordination happens entirely through the log: claim-race resolution and stale-claim recovery require no other channel.
