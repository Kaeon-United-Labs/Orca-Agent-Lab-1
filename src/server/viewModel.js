"use strict";

const taskState = require("../taskState");
const { isTask, isDevice, isNote, subtype } = require("../tags");
const { findLatestDeviceEntry, listDeviceAliases } = require("../devices");

function noteView(note) {
	return {
		id: String(note._id),
		content: note.content,
		subtype: subtype(note) || "general",
		author: note.properties.metadata && note.properties.metadata.author,
		time: note.properties.metadata && note.properties.metadata.time,
		ephemeral: Boolean(note.properties.ephemeral)
	};
}

function taskView(index, task) {
	const state = taskState.deriveState(index, task);
	const notes = taskState.notesFor(index, task._id).map(noteView);
	const children = taskState.childTasksFor(index, task._id).map((child) => taskView(index, child));

	return {
		id: String(task._id),
		content: task.content,
		state,
		depth: taskState.computeDepth(index, task),
		author: task.properties.metadata && task.properties.metadata.author,
		time: task.properties.metadata && task.properties.metadata.time,
		notes,
		children
	};
}

function deviceView(entry) {
	const d = entry.properties.device;
	return {
		alias: (entry.properties.id || [])[0],
		host: d.host,
		port: d.port,
		user: d.user,
		verified: d.verified,
		capabilities: d.capabilities || []
	};
}

function buildView(fullLog) {
	const index = taskState.buildIndex(fullLog);

	// Top-level tasks: tasks with no parent task link.
	const topLevelTasks = fullLog
		.filter(isTask)
		.filter((task) => !taskState.parentTaskOf(index, task))
		.map((task) => taskView(index, task));

	const generalNotes = fullLog
		.filter(isNote)
		.filter((note) => !note.properties.links || note.properties.links.length === 0)
		.map(noteView);

	const devices = listDeviceAliases(fullLog)
		.map((alias) => findLatestDeviceEntry(fullLog, alias))
		.filter(Boolean)
		.map(deviceView);

	return { tasks: topLevelTasks, generalNotes, devices };
}

module.exports = { buildView };
