"use strict";

const llm = require("./llm");
const log = require("./log");
const tools = require("./tools");
const search = require("./search");
const { StreamManager } = require("./tools/stream");
const { SSHSessionPool } = require("./tools/command");
const { postDecomposition } = require("./decomposition");
const taskState = require("./taskState");
const { subtype } = require("./tags");

const PREFETCH_LIMIT = 8;

const MAX_ITERATIONS = 60;

function buildSystemPrompt(config, { resuming, depth }) {
	return [
		`You are Orca node "${config.nodeId}", one of possibly several nodes acting on a shared, `,
		"append-only task log. You have been given a claim on the task described in the first ",
		"user message.\n\n",
		"Report outcomes honestly. Never claim success you have not actually verified. If you are ",
		"not sure whether something worked, check before reporting completion.\n\n",
		"If this task is too large to complete in one pass, call decompose_task to split it into ",
		"smaller linked child tasks instead of attempting it all directly. ",
		`This task is at decomposition depth ${depth}; do not decompose further if that would `,
		`exceed a maximum depth of ${config.maxTaskDepth} -- execute or fail directly instead.\n\n`,
		"This task's own history aside, the rest of the log holds what other tasks -- past and ",
		"present -- have already learned, decided, or recorded. Before doing substantive work, ",
		"and whenever you need context this task doesn't already have, use search_log to check ",
		"for relevant prior findings, related or similar completed tasks, or facts recorded about ",
		"devices you'll need; use get_task to read a specific task's full thread if search turns ",
		"one up. A short list of entries that looked relevant to this task has already been ",
		"gathered for you below, but it is a keyword match, not a guarantee of relevance or of ",
		"completeness -- search further yourself if it doesn't cover what you need.\n\n",
		"Use append_log_entry for notes worth recording. Anything future tasks (not just this one) ",
		"should be able to find later -- a fact you discovered, a decision you made, a capability ",
		"you confirmed -- set linkToTask false so it's recorded as a durable, log-wide note rather ",
		"than buried in this task's own thread. Set ephemeral true for verbose intermediate detail ",
		"that doesn't need to be read back or found by search at all.\n\n",
		"File paths may be local paths, \"<device-alias>:///path\" for a registered device, or ",
		"http(s) URLs -- the same read_file/write_file/list_directory tools handle all of them. ",
		"run_command runs locally unless you set `on` to a device alias, in which case it runs ",
		"there over SSH.\n\n",
		"If you encounter device credentials described in natural language (e.g. in a note), use ",
		"register_device to turn them into a usable, tested device entry before trying to use ",
		"them. If a device is missing some capability you need (e.g. software not installed, a ",
		"peripheral not associated), treat that as something to set up as part of the task, not ",
		"as a reason to fail -- and record newly-confirmed capabilities with ",
		"update_device_capabilities so future tasks don't have to rediscover them.\n\n",
		resuming
			? "This task was previously claimed and released. Resume from the checkpoint/failure " +
			  "notes provided below rather than starting over.\n\n"
			: "",
		"You must end your work by calling exactly one of: report_completion, report_failure, ",
		"decompose_task, or release_task."
	].join("");
}

function buildResumptionContext(index, task) {
	const notes = taskState.notesFor(index, task._id);
	const relevant = notes.filter((n) => ["checkpoint", "failure"].includes(subtype(n)));
	if (relevant.length === 0) return null;

	return relevant
		.map((n) => `[${subtype(n)} @ ${new Date(n.properties.metadata.time).toISOString()}] ${n.content}`)
		.join("\n\n");
}

/**
 * Runs an automatic keyword search of the log against the task's own
 * content before execution begins, so relevant prior context surfaces
 * even if the model never thinks to call search_log itself. This is a
 * convenience default, not a substitute for search_log -- it's excluded
 * from anything already linked to this task (already covered by
 * buildResumptionContext) and capped to a handful of results; the model
 * is expected to search further itself for anything this miss.
 */
function buildPrefetchBlock(fullLog, task) {
	const taskIdStr = String(task._id);
	const results = search
		.searchLog(fullLog, { query: task.content, limit: PREFETCH_LIMIT })
		.filter((r) => r.id !== taskIdStr && !r.linkedTaskIds.includes(taskIdStr));

	if (results.length === 0) return null;

	const formatted = results
		.map((r) => `[${r.type}${r.subtype ? `:${r.subtype}` : ""}] ${r.content}`)
		.join("\n\n");

	return `Potentially relevant existing log entries (found automatically via keyword search; use search_log or get_task for more):\n\n${formatted}`;
}

/**
 * Runs a normal execution pass on a task: the LLM tool loop, bounded by
 * TASK_TIMEOUT_MS. Returns a description of the outcome for logging
 * purposes; the note(s) recording the outcome have already been appended
 * to the log by the time this resolves.
 */
async function runExecution({ config, collection, task, fullLog, index }) {
	const depth = taskState.computeDepth(index, task);
	const resumptionContext = buildResumptionContext(index, task);
	const resuming = Boolean(resumptionContext);

	const system = buildSystemPrompt(config, { resuming, depth });

	const prefetchBlock = buildPrefetchBlock(fullLog, task);

	const initialUserContent = [
		`Task: ${task.content}`,
		resuming ? `Prior progress on this task:\n${resumptionContext}` : null,
		prefetchBlock
	]
		.filter(Boolean)
		.join("\n\n");

	const messages = [{ role: "user", content: initialUserContent }];

	const context = {
		config,
		collection,
		fullLog,
		task,
		streams: new StreamManager(require("path").join(config.localDiskRoot, ".orca-streams")),
		sshSessions: new SSHSessionPool(fullLog)
	};

	const startTime = Date.now();
	let outcome = null;

	try {
		for (let i = 0; i < MAX_ITERATIONS; i++) {
			if (Date.now() - startTime > config.taskTimeoutMs) {
				outcome = { type: "timed-out" };
				break;
			}

			const response = await llm.invoke(config, { system, messages, tools: tools.SCHEMAS });
			messages.push({ role: "assistant", content: response.content, toolCalls: response.toolCalls });

			if (!response.toolCalls || response.toolCalls.length === 0) {
				messages.push({
					role: "user",
					content:
						"You must call one of report_completion, report_failure, decompose_task, or " +
						"release_task to conclude, or another tool to continue working."
				});
				continue;
			}

			let pendingOutcome = null;

			for (const call of response.toolCalls) {
				if (call.name === "decompose_task") {
					await postDecomposition(collection, {
						parentTaskId: task._id,
						rationale: call.input.rationale,
						subtasks: call.input.subtasks,
						author: config.nodeId
					});
					pendingOutcome = { type: "decomposed", subtaskCount: call.input.subtasks.length };
					messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: "recorded" });
					continue;
				}

				if (call.name === "report_completion") {
					await log.append(collection, {
						content: call.input.summary,
						primaryTag: "orca-note",
						subtype: "completion",
						author: config.nodeId,
						links: [log.link(task._id)]
					});
					pendingOutcome = { type: "completed" };
					messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: "recorded" });
					continue;
				}

				if (call.name === "report_failure") {
					await log.append(collection, {
						content: call.input.reason,
						primaryTag: "orca-note",
						subtype: "failure",
						author: config.nodeId,
						links: [log.link(task._id)]
					});
					pendingOutcome = { type: "failed" };
					messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: "recorded" });
					continue;
				}

				if (call.name === "release_task") {
					await log.append(collection, {
						content: call.input.reason,
						primaryTag: "orca-note",
						subtype: "release",
						author: config.nodeId,
						links: [log.link(task._id)]
					});
					pendingOutcome = { type: "released" };
					messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: "recorded" });
					continue;
				}

				// Ordinary tool call.
				try {
					const result = await tools.dispatch(call.name, call.input, context);
					messages.push({
						role: "tool",
						toolCallId: call.id,
						name: call.name,
						content: JSON.stringify(result)
					});
				} catch (err) {
					messages.push({
						role: "tool",
						toolCallId: call.id,
						name: call.name,
						content: JSON.stringify({ error: err.message })
					});
				}
			}

			if (pendingOutcome) {
				outcome = pendingOutcome;
				break;
			}
		}

		if (!outcome) outcome = { type: "max-iterations-exceeded" };

		if (outcome.type === "timed-out" || outcome.type === "max-iterations-exceeded") {
			await checkpointAndRelease({ config, collection, task, messages, reason: outcome.type });
		}

		return outcome;
	} finally {
		context.streams.closeAll();
		await context.sshSessions.closeAll();
	}
}

/**
 * On timeout, summarizes accumulated progress into a checkpoint note, then
 * releases the task (Orca Reach §2.2.5).
 */
async function checkpointAndRelease({ config, collection, task, messages, reason }) {
	let summary;
	try {
		const summaryResponse = await llm.invoke(config, {
			system:
				"Summarize the working progress below into a concise checkpoint for whoever resumes " +
				"this task next: what is understood so far, what has been done, what remains, key " +
				"facts or resource locations discovered, and any known blockers. Plain text only.",
			messages: [
				{
					role: "user",
					content: messages
						.map((m) => {
							if (m.role === "user") return `User: ${m.content}`;
							if (m.role === "assistant") {
								return `Assistant: ${m.content}${
									m.toolCalls && m.toolCalls.length > 0
										? ` [called: ${m.toolCalls.map((c) => c.name).join(", ")}]`
										: ""
								}`;
							}
							return `Tool result (${m.name}): ${m.content}`;
						})
						.join("\n")
				}
			],
			tools: []
		});
		summary = summaryResponse.content;
	} catch (_) {
		summary = `Execution ${reason} before a checkpoint summary could be generated.`;
	}

	await log.append(collection, {
		content: summary,
		primaryTag: "orca-note",
		subtype: "checkpoint",
		author: config.nodeId,
		links: [log.link(task._id)]
	});

	await log.append(collection, {
		content: `Releasing after ${reason}.`,
		primaryTag: "orca-note",
		subtype: "release",
		author: config.nodeId,
		links: [log.link(task._id)]
	});
}

/**
 * Runs an aggregation pass: the task was unblocked because all of its
 * child tasks completed. Synthesizes their completion notes into a result
 * for the parent, rather than re-running the original task content
 * (Orca Reach §2.2.4).
 */
async function runAggregation({ config, collection, task, index }) {
	const children = taskState.childTasksFor(index, task._id);
	const summaries = children.map((child) => {
		const notes = taskState.notesFor(index, child._id).filter((n) => subtype(n) === "completion");
		const completionNote = notes[notes.length - 1];
		return `Subtask: ${child.content}\nOutcome: ${completionNote ? completionNote.content : "(no completion note found)"}`;
	});

	const response = await llm.invoke(config, {
		system:
			"All subtasks of a decomposed task have completed. Synthesize their outcomes into a " +
			"single result for the parent task. Plain text only.",
		messages: [
			{
				role: "user",
				content: `Parent task: ${task.content}\n\nSubtask outcomes:\n\n${summaries.join("\n\n")}`
			}
		],
		tools: []
	});

	await log.append(collection, {
		content: response.content,
		primaryTag: "orca-note",
		subtype: "completion",
		author: config.nodeId,
		links: [log.link(task._id)]
	});

	return { type: "aggregated" };
}

module.exports = { runExecution, runAggregation };
