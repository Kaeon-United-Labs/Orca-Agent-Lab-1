"use strict";

const log = require("./log");
const taskState = require("./taskState");
const { isTask, isNote, subtype, linkTargets } = require("./tags");
const { runExecution, runAggregation } = require("./execution");

/**
 * Scans for tasks in the Claimed state whose most recent claim note is
 * older than TASK_TIMEOUT_MS, and releases them (base spec §2.7.11).
 */
async function recoverStuckClaims(collection, fullLog, index, taskTimeoutMs, nodeId) {
	const now = Date.now();
	for (const entry of fullLog) {
		if (!isTask(entry)) continue;
		const state = taskState.deriveState(index, entry);
		if (state !== taskState.STATES.CLAIMED) continue;

		const notes = taskState.notesFor(index, entry._id);
		const claimNotes = notes.filter((n) => isNote(n) && subtype(n) === "claim");
		const lastClaim = claimNotes[claimNotes.length - 1];
		if (!lastClaim) continue;

		const claimAge = now - lastClaim.properties.metadata.time;
		if (claimAge > taskTimeoutMs) {
			await log.append(collection, {
				content: `Releasing stuck claim (idle for ${Math.round(claimAge / 1000)}s, exceeding TASK_TIMEOUT_MS).`,
				primaryTag: "orca-note",
				subtype: "release",
				author: nodeId,
				links: [log.link(entry._id)]
			});
		}
	}
}

/**
 * Selects the oldest claimable, non-Blocked task by insertion order.
 * Task selection is pure log-reading logic; it does not invoke the LLM
 * (base spec §2.7.4).
 */
function selectTask(fullLog, index) {
	for (const entry of fullLog) {
		if (!isTask(entry)) continue;
		// Only consider top-level candidates directly; child tasks are
		// equally eligible once claimable, so no special-casing is needed
		// here -- state derivation already accounts for parent/child
		// relationships via the Blocked state.
		const state = taskState.deriveState(index, entry);
		if (taskState.isClaimable(state)) return entry;
	}
	return null;
}

/**
 * Claims a task, then re-reads the log to resolve concurrent claims by
 * other nodes: if another node's claim on the same task appears earlier
 * in the log, this node treats the task as claimed by that node and
 * releases its own claim (base spec §2.3.4).
 */
async function claimWithRaceResolution(collection, task, nodeId) {
	await log.append(collection, {
		content: `Claiming task.`,
		primaryTag: "orca-note",
		subtype: "claim",
		author: nodeId,
		links: [log.link(task._id)]
	});

	const fullLog = await log.fetchAll(collection);
	const index = taskState.buildIndex(fullLog);
	const claimNotes = taskState
		.notesFor(index, task._id)
		.filter((n) => isNote(n) && subtype(n) === "claim");

	const earliestClaim = claimNotes[0];
	const wonRace = earliestClaim && earliestClaim.properties.metadata.author === nodeId;

	if (!wonRace) {
		await log.append(collection, {
			content: `Releasing: task was claimed by "${earliestClaim.properties.metadata.author}" first.`,
			primaryTag: "orca-note",
			subtype: "release",
			author: nodeId,
			links: [log.link(task._id)]
		});
	}

	return { wonRace, fullLog, index };
}

async function pollOnce(collection, config) {
	let fullLog = await log.fetchAll(collection);
	let index = taskState.buildIndex(fullLog);

	await recoverStuckClaims(collection, fullLog, index, config.taskTimeoutMs, config.nodeId);

	fullLog = await log.fetchAll(collection);
	index = taskState.buildIndex(fullLog);

	const task = selectTask(fullLog, index);
	if (!task) return { acted: false };

	const { wonRace, fullLog: postClaimLog, index: postClaimIndex } = await claimWithRaceResolution(
		collection,
		task,
		config.nodeId
	);
	if (!wonRace) return { acted: false };

	const aggregating = taskState.isAggregationPending(postClaimIndex, task);

	const outcome = aggregating
		? await runAggregation({ config, collection, task, index: postClaimIndex })
		: await runExecution({ config, collection, task, fullLog: postClaimLog, index: postClaimIndex });

	return { acted: true, taskId: task._id, outcome };
}

/**
 * Runs the poll loop indefinitely. Concurrency is capped at one task at a
 * time by construction: pollOnce awaits full resolution (completion,
 * failure, decomposition, release, or timeout) before returning, and the
 * loop does not start its next iteration until it does (base spec §2.7.8).
 */
async function start(collection, config, { signal } = {}) {
	// eslint-disable-next-line no-unmodified-loop-condition
	while (!signal || !signal.aborted) {
		try {
			const result = await pollOnce(collection, config);
			if (!result.acted) {
				await sleep(config.pollIntervalMs);
			}
		} catch (err) {
			// eslint-disable-next-line no-console
			console.error("Orca Reach agent loop error:", err);
			await sleep(config.pollIntervalMs);
		}
	}
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = { start, pollOnce, selectTask, recoverStuckClaims, claimWithRaceResolution };
