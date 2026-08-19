"use strict";

const { isTask, isNote, isAuthoritative, subtype, linkTargets } = require("./tags");

const STATES = Object.freeze({
	UNCLAIMED: "unclaimed",
	CLAIMED: "claimed",
	COMPLETE: "complete",
	FAILED: "failed",
	RELEASED: "released",
	BLOCKED: "blocked" // Orca Reach extension
});

/**
 * Builds an index over the full log to make task-state derivation and
 * traversal efficient: entries by id, notes linked to each task (in log
 * order), and child tasks linked to each parent task (in log order).
 */
function buildIndex(log) {
	const byId = new Map();
	for (const entry of log) byId.set(String(entry._id), entry);

	const notesByTaskId = new Map();
	const childTasksByParentId = new Map();

	for (const entry of log) {
		if (isNote(entry)) {
			for (const targetId of linkTargets(entry)) {
				const key = String(targetId);
				if (!notesByTaskId.has(key)) notesByTaskId.set(key, []);
				notesByTaskId.get(key).push(entry);
			}
		} else if (isTask(entry)) {
			for (const targetId of linkTargets(entry)) {
				const parent = byId.get(String(targetId));
				if (parent && isTask(parent)) {
					const key = String(targetId);
					if (!childTasksByParentId.has(key)) childTasksByParentId.set(key, []);
					childTasksByParentId.get(key).push(entry);
				}
			}
		}
	}

	return { byId, notesByTaskId, childTasksByParentId };
}

function notesFor(index, taskId) {
	return index.notesByTaskId.get(String(taskId)) || [];
}

function childTasksFor(index, taskId) {
	return index.childTasksByParentId.get(String(taskId)) || [];
}

/**
 * Finds a task entry's parent task, if any, via its own links (a task
 * inherits its parent the same way a note does: a link from child to
 * parent, per Orca Reach §2.2.2, extending Orca §2.1.3.2).
 */
function parentTaskOf(index, task) {
	for (const targetId of linkTargets(task)) {
		const candidate = index.byId.get(String(targetId));
		if (candidate && isTask(candidate)) return candidate;
	}
	return null;
}

function computeDepth(index, task, seen) {
	seen = seen || new Set();
	const key = String(task._id);
	if (seen.has(key)) return 0; // guard against malformed cycles
	seen.add(key);

	const parent = parentTaskOf(index, task);
	if (!parent) return 0;
	return 1 + computeDepth(index, parent, seen);
}

/**
 * Derives the current state of a task by reading its linked notes (base
 * Orca) and, for the Blocked state, its linked child tasks (Orca Reach
 * §2.2.3).
 */
function deriveState(index, task, cache) {
	cache = cache || new Map();
	const key = String(task._id);
	if (cache.has(key)) return cache.get(key);

	const notes = notesFor(index, task._id).filter(isAuthoritative);
	const last = notes[notes.length - 1];

	let state;
	if (!last) {
		state = STATES.UNCLAIMED;
	} else {
		switch (subtype(last)) {
			case "claim":
				state = STATES.CLAIMED;
				break;
			case "completion":
				state = STATES.COMPLETE;
				break;
			case "failure":
				state = STATES.FAILED;
				break;
			case "release":
				state = STATES.RELEASED;
				break;
			case "decomposition": {
				const children = childTasksFor(index, task._id);
				const allComplete =
					children.length > 0 &&
					children.every((child) => deriveState(index, child, cache) === STATES.COMPLETE);
				state = allComplete ? STATES.UNCLAIMED : STATES.BLOCKED;
				break;
			}
			default:
				state = STATES.UNCLAIMED;
		}
	}

	cache.set(key, state);
	return state;
}

/**
 * Whether a task is presently eligible to be claimed: Unclaimed or
 * Released, and not Blocked. (Released is functionally claimable the same
 * as Unclaimed; it is kept as a distinct label for observability.)
 */
function isClaimable(state) {
	return state === STATES.UNCLAIMED || state === STATES.RELEASED;
}

/**
 * True if the task was just unblocked by its final child completing --
 * i.e. its most recent authoritative note is a decomposition note and its
 * derived state is now Unclaimed. A node claiming such a task should run
 * an aggregation pass rather than a fresh execution pass (Orca Reach
 * §2.2.4).
 */
function isAggregationPending(index, task) {
	const notes = notesFor(index, task._id).filter(isAuthoritative);
	const last = notes[notes.length - 1];
	if (!last || subtype(last) !== "decomposition") return false;
	return deriveState(index, task) === STATES.UNCLAIMED;
}

/**
 * Assembles a specific task's full thread -- content, derived state, and
 * its linked notes (ephemeral ones excluded, same rationale as
 * search.js) -- for a node that found the task's id via search_log and
 * wants to read it in full rather than just the snippet search returned.
 */
function getTaskThread(fullLog, taskId) {
	const index = buildIndex(fullLog);
	const task = index.byId.get(String(taskId));
	if (!task) throw new Error(`No log entry with id "${taskId}".`);

	const notes = notesFor(index, taskId)
		.filter((n) => !(n.properties && n.properties.ephemeral))
		.map((n) => ({
			subtype: subtype(n),
			content: n.content,
			author: n.properties.metadata && n.properties.metadata.author,
			time: n.properties.metadata && n.properties.metadata.time
		}));

	const children = childTasksFor(index, taskId).map((c) => ({
		id: String(c._id),
		content: c.content,
		state: deriveState(index, c)
	}));

	return {
		id: String(task._id),
		content: task.content,
		state: deriveState(index, task),
		notes,
		childTasks: children
	};
}

module.exports = {
	STATES,
	buildIndex,
	notesFor,
	childTasksFor,
	parentTaskOf,
	computeDepth,
	deriveState,
	isClaimable,
	isAggregationPending,
	getTaskThread
};
