"use strict";

const fileio = require("./fileio");
const { runCommand } = require("./command");
const { httpRequest } = require("./http");
const log = require("../log");
const { registerDevice } = require("../devices");
const search = require("../search");
const taskState = require("../taskState");

/**
 * Tool schemas given to the LLM. Every context-executing tool (file IO,
 * commands, HTTP, streaming, device registration) is available at all
 * times; only the three outcome tools (report_completion, report_failure,
 * decompose_task) and release_task end the execution loop.
 */
const SCHEMAS = [
	{
		name: "read_file",
		description:
			"Read a file's contents. Accepts a Virtual System Path: a local path, " +
			'"<device-alias>:///absolute/path" for a registered device, or an http(s) URL.',
		inputSchema: {
			type: "object",
			properties: { path: { type: "string" } },
			required: ["path"]
		}
	},
	{
		name: "write_file",
		description: "Write content to a file, addressed the same way as read_file.",
		inputSchema: {
			type: "object",
			properties: { path: { type: "string" }, content: { type: "string" } },
			required: ["path", "content"]
		}
	},
	{
		name: "list_directory",
		description: "List a directory's contents. Local and device disks only.",
		inputSchema: {
			type: "object",
			properties: { path: { type: "string" } },
			required: ["path"]
		}
	},
	{
		name: "run_command",
		description:
			"Run a shell command. Omit `on` to run on the host this node itself is running on; " +
			"set `on` to a registered device alias to run over SSH on that device.",
		inputSchema: {
			type: "object",
			properties: {
				command: { type: "string" },
				on: { type: "string", description: "Device alias, or omit for local execution." },
				cwd: { type: "string" },
				stdin: { type: "string" },
				timeoutMs: { type: "number" }
			},
			required: ["command"]
		}
	},
	{
		name: "http_request",
		description: "Make an HTTP request.",
		inputSchema: {
			type: "object",
			properties: {
				request: {
					type: "object",
					properties: {
						method: { type: "string" },
						uri: { type: "string" },
						version: { type: "string" }
					},
					required: ["method", "uri"]
				},
				headers: { type: "object" },
				body: { type: "string" }
			},
			required: ["request"]
		}
	},
	{
		name: "stream_open",
		description: "Open a long-lived/streaming HTTP request (e.g. SSE). Returns a streamId.",
		inputSchema: {
			type: "object",
			properties: {
				request: {
					type: "object",
					properties: { method: { type: "string" }, uri: { type: "string" } },
					required: ["method", "uri"]
				},
				headers: { type: "object" },
				body: { type: "string" }
			},
			required: ["request"]
		}
	},
	{
		name: "stream_read",
		description: "Read newly available data from an open stream since a given position.",
		inputSchema: {
			type: "object",
			properties: { streamId: { type: "string" }, since: { type: "number" } },
			required: ["streamId"]
		}
	},
	{
		name: "stream_close",
		description: "Close an open stream.",
		inputSchema: {
			type: "object",
			properties: { streamId: { type: "string" } },
			required: ["streamId"]
		}
	},
	{
		name: "register_device",
		description:
			"Register SSH access to a device from extracted credentials (e.g. parsed from a " +
			"natural-language note). Tests connectivity before committing; only writes a " +
			"verified device entry on success.",
		inputSchema: {
			type: "object",
			properties: {
				alias: { type: "string" },
				host: { type: "string" },
				port: { type: "number" },
				user: { type: "string" },
				authType: { type: "string", enum: ["key", "password"] },
				authRef: {
					type: "string",
					description: "Name of the environment variable holding the key or password."
				}
			},
			required: ["alias", "host", "user", "authType", "authRef"]
		}
	},
	{
		name: "update_device_capabilities",
		description:
			"Record capabilities discovered on a registered device (e.g. installed tooling, " +
			"reachable sub-devices), so future tasks don't have to rediscover them.",
		inputSchema: {
			type: "object",
			properties: {
				alias: { type: "string" },
				capabilities: { type: "array", items: { type: "string" } }
			},
			required: ["alias", "capabilities"]
		}
	},
	{
		name: "append_log_entry",
		description:
			"Append a note to the event log. By default it is linked to the current task. Set " +
			"linkToTask false to instead write a durable, log-wide note not tied to this task -- " +
			"use this for findings, facts, or context worth preserving for future tasks to " +
			"discover via search_log (e.g. \"the fieldbox Pi's WiFi interface is wlan0\"). Set " +
			"ephemeral true for disposable intermediate detail that doesn't need to be read back " +
			"later; ephemeral notes are excluded from search_log results.",
		inputSchema: {
			type: "object",
			properties: {
				content: { type: "string" },
				linkToTask: { type: "boolean" },
				ephemeral: { type: "boolean" }
			},
			required: ["content"]
		}
	},
	{
		name: "search_log",
		description:
			"Search the entire event log -- other tasks, general notes, and device entries -- for " +
			"content relevant to a query. Use this before starting substantive work, and whenever " +
			"you need context this task doesn't already have (e.g. \"has anything already " +
			"discovered how to reach this device\", \"has a similar task been done before\").",
		inputSchema: {
			type: "object",
			properties: {
				query: { type: "string", description: "Keywords to search for." },
				tags: {
					type: "array",
					items: { type: "string" },
					description: "Optional: restrict to entries carrying any of these tags."
				},
				limit: { type: "number" }
			},
			required: ["query"]
		}
	},
	{
		name: "get_task",
		description:
			"Read a specific task's full thread -- content, current state, and all its linked " +
			"notes -- by id, e.g. after finding it via search_log.",
		inputSchema: {
			type: "object",
			properties: { taskId: { type: "string" } },
			required: ["taskId"]
		}
	},
	{
		name: "decompose_task",
		description:
			"Decompose the current task into linked child tasks when it is too large for a " +
			"single execution pass. Ends this execution pass; the task becomes Blocked until " +
			"all children complete, at which point it (or another node) will aggregate the " +
			"results.",
		inputSchema: {
			type: "object",
			properties: {
				rationale: { type: "string" },
				subtasks: { type: "array", items: { type: "string" } }
			},
			required: ["rationale", "subtasks"]
		}
	},
	{
		name: "report_completion",
		description: "Report that the current task is complete. Ends this execution pass.",
		inputSchema: {
			type: "object",
			properties: { summary: { type: "string" } },
			required: ["summary"]
		}
	},
	{
		name: "report_failure",
		description: "Report that the current task could not be completed. Ends this execution pass.",
		inputSchema: {
			type: "object",
			properties: { reason: { type: "string" } },
			required: ["reason"]
		}
	},
	{
		name: "release_task",
		description:
			"Voluntarily release the task before completion or failure (e.g. it is blocked on " +
			"something outside this node's control). Ends this execution pass.",
		inputSchema: {
			type: "object",
			properties: { reason: { type: "string" } },
			required: ["reason"]
		}
	}
];

// Tool names that end the execution loop when called.
const OUTCOME_TOOLS = new Set(["decompose_task", "report_completion", "report_failure", "release_task"]);

// Tool calls that append to the log mutate context.fullLog with what they
// wrote, so that later search_log/get_task calls within the same
// execution session see entries this session itself just appended (e.g. a
// device just registered, or a finding just recorded), rather than only
// what was present as of the task's claim.
function trackAppended(context, entryOrEntries) {
	const entries = Array.isArray(entryOrEntries) ? entryOrEntries : [entryOrEntries];
	for (const entry of entries) {
		if (entry && entry._id && entry.properties) context.fullLog.push(entry);
	}
}

async function dispatch(name, input, context) {
	switch (name) {
		case "read_file":
			return fileio.readFile(context, input);
		case "write_file":
			return fileio.writeFile(context, input);
		case "list_directory":
			return fileio.listDirectory(context, input);
		case "run_command":
			return runCommand(context, input);
		case "http_request":
			return httpRequest(context, input);
		case "stream_open":
			return { streamId: await context.streams.open(input) };
		case "stream_read":
			return context.streams.read(input.streamId, input.since);
		case "stream_close":
			context.streams.close(input.streamId);
			return { closed: true };
		case "register_device": {
			const result = await registerDevice(context.collection, {
				alias: input.alias,
				host: input.host,
				port: input.port,
				user: input.user,
				authType: input.authType,
				authRef: input.authRef,
				author: context.config.nodeId
			});
			trackAppended(context, result.entry);
			return result;
		}
		case "update_device_capabilities": {
			const devices = require("../devices");
			const entry = await devices.updateDeviceCapabilities(
				context.collection,
				context.fullLog,
				input.alias,
				input.capabilities,
				context.config.nodeId
			);
			trackAppended(context, entry);
			return entry;
		}
		case "append_log_entry": {
			const entry = await log.append(context.collection, {
				content: input.content,
				primaryTag: "orca-note",
				author: context.config.nodeId,
				links: input.linkToTask === false ? undefined : [log.link(context.task._id)],
				extraProperties: input.ephemeral ? { ephemeral: true } : undefined
			});
			trackAppended(context, entry);
			return entry;
		}
		case "search_log":
			return search.searchLog(context.fullLog, {
				query: input.query,
				tags: input.tags,
				limit: input.limit
			});
		case "get_task":
			return taskState.getTaskThread(context.fullLog, input.taskId);
		default:
			throw new Error(`Unknown tool "${name}".`);
	}
}

module.exports = { SCHEMAS, OUTCOME_TOOLS, dispatch };
