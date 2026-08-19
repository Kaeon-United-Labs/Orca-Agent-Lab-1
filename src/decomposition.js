"use strict";

const log = require("./log");

/**
 * Posts a decomposition note linked to the parent task, followed by one
 * child task per subtask description, each linked directly back to the
 * parent (Orca Reach §2.2.1-2.2.2). The decomposition note itself carries
 * only the rationale -- child tasks are discovered by querying the log for
 * tasks linked to the parent, not duplicated in the note's content.
 */
async function postDecomposition(collection, { parentTaskId, rationale, subtasks, author }) {
	const decompositionNote = await log.append(collection, {
		content: rationale,
		primaryTag: "orca-note",
		subtype: "decomposition",
		author,
		links: [log.link(parentTaskId)]
	});

	const childTasks = [];
	for (const subtaskContent of subtasks) {
		const child = await log.append(collection, {
			content: subtaskContent,
			primaryTag: "orca-task",
			author,
			links: [log.link(parentTaskId)]
		});
		childTasks.push(child);
	}

	return { decompositionNote, childTasks };
}

module.exports = { postDecomposition };
