import { idString } from './log.js';

/**
 * Pure logic for deriving task state from the event log (spec 2.2.1).
 * No I/O and no LLM involvement (spec 2.7.4).
 *
 * State machine notes
 * -------------------
 * The spec says the most recent authoritative note (claim, completion,
 * failure, release) defines the current state, and also (2.4) that a node
 * shall not complete/fail a task it does not hold. To keep those two rules
 * consistent we track the current claim holder while replaying notes in log
 * order, and apply authoritative notes as follows:
 *
 *  - claim       — takes effect only when the task is unclaimed or released.
 *                  A claim appended while another claim is live is a losing
 *                  competing claim (2.3.4) and does not change state.
 *  - completion  — takes effect only when authored by the current holder.
 *  - failure     — takes effect only when authored by the current holder.
 *  - release     — takes effect when authored by the current holder, OR when
 *                  the release note links the holder's claim note (this is
 *                  how stuck-claim recovery (2.7.11) releases another node's
 *                  stale claim). A losing claimant's courtesy release links
 *                  its own losing claim note and therefore does not disturb
 *                  the live claim.
 */

export const TASK_STATES = ['unclaimed', 'claimed', 'complete', 'failed', 'released'];

function primaryType(entry) {
  const tags = entry?.properties?.tags;
  return Array.isArray(tags) && tags.length > 0 ? tags[0] : null;
}

function noteSubtype(entry) {
  const tags = entry?.properties?.tags;
  if (!Array.isArray(tags) || tags.length < 3) return null;
  const sub = tags[2];
  return ['claim', 'completion', 'failure', 'release'].includes(sub) ? sub : null;
}

function linkTargets(entry) {
  const links = entry?.properties?.links;
  if (!Array.isArray(links)) return [];
  return links.map((l) => idString(l?.target)).filter(Boolean);
}

/**
 * Derives the current view of every task in the log.
 *
 * @param {Array<object>} entries — all log entries in insertion order.
 * @returns {Array<object>} task views, in insertion order, each shaped as:
 *   {
 *     id, content, author, time,
 *     state,                       // one of TASK_STATES
 *     claim: { author, claimId, time } | null,   // live claim, if any
 *     notes: [{ id, content, author, time, subtype, effective }]
 *   }
 */
export function deriveTasks(entries) {
  const tasks = new Map(); // task id -> view

  for (const entry of entries) {
    if (primaryType(entry) === 'orca-task') {
      tasks.set(idString(entry._id), {
        id: idString(entry._id),
        content: entry.content,
        author: entry?.properties?.metadata?.author ?? null,
        time: entry?.properties?.metadata?.time ?? null,
        state: 'unclaimed',
        claim: null,
        notes: [],
      });
    }
  }

  for (const entry of entries) {
    if (primaryType(entry) !== 'orca-note') continue;
    const targets = linkTargets(entry);
    for (const target of targets) {
      const task = tasks.get(target);
      if (!task) continue;
      applyNote(task, entry);
    }
  }

  return [...tasks.values()];
}

function applyNote(task, entry) {
  const subtype = noteSubtype(entry);
  const author = entry?.properties?.metadata?.author ?? null;
  const noteId = idString(entry._id);
  let effective = false;

  switch (subtype) {
    case 'claim':
      if (task.state === 'unclaimed' || task.state === 'released') {
        task.state = 'claimed';
        task.claim = {
          author,
          claimId: noteId,
          time: entry?.properties?.metadata?.time ?? null,
        };
        effective = true;
      }
      break;
    case 'completion':
      if (task.state === 'claimed' && author === task.claim?.author) {
        task.state = 'complete';
        task.claim = null;
        effective = true;
      }
      break;
    case 'failure':
      if (task.state === 'claimed' && author === task.claim?.author) {
        task.state = 'failed';
        task.claim = null;
        effective = true;
      }
      break;
    case 'release': {
      const releasesHolderClaim =
        task.state === 'claimed' &&
        (author === task.claim?.author ||
          linkTargets(entry).includes(task.claim?.claimId));
      if (releasesHolderClaim) {
        task.state = 'released';
        task.claim = null;
        effective = true;
      }
      break;
    }
    default:
      // General note: informational only, never authoritative (spec 2.2.2).
      break;
  }

  task.notes.push({
    id: noteId,
    content: entry.content,
    author,
    time: entry?.properties?.metadata?.time ?? null,
    subtype,
    effective,
  });
}

/**
 * Selects the oldest claimable task by insertion order (spec 2.7.4).
 * Both unclaimed and released tasks are available to be claimed (2.2.1).
 */
export function selectOldestUnclaimed(taskViews) {
  return (
    taskViews.find((t) => t.state === 'unclaimed' || t.state === 'released') ?? null
  );
}

/**
 * After this node appends a claim and re-reads the log (spec 2.3.4), the
 * claim stands iff the task is claimed and the live claim is ours. Because
 * claims are applied in log order, the earliest claim in the current round
 * wins, exactly as 2.3.4 requires.
 */
export function claimStands(taskView, nodeId, myClaimId) {
  return (
    taskView != null &&
    taskView.state === 'claimed' &&
    taskView.claim?.author === nodeId &&
    taskView.claim?.claimId === idString(myClaimId)
  );
}

/**
 * Finds tasks whose live claim is older than `timeoutMs` (spec 2.7.11).
 */
export function findStuckClaims(taskViews, timeoutMs, now = Date.now()) {
  return taskViews.filter(
    (t) =>
      t.state === 'claimed' &&
      typeof t.claim?.time === 'number' &&
      now - t.claim.time > timeoutMs
  );
}
