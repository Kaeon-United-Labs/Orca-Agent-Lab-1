"use strict";

const { isOrca, tags, primaryTag, subtype, linkTargets } = require("./tags");

function typeOf(entry) {
	const p = primaryTag(entry);
	if (p === "orca-task") return "task";
	if (p === "orca-device") return "device";
	return "note";
}

function formatResult(entry) {
	return {
		id: String(entry._id),
		type: typeOf(entry),
		subtype: subtype(entry),
		content: entry.content,
		author: entry.properties.metadata && entry.properties.metadata.author,
		time: entry.properties.metadata && entry.properties.metadata.time,
		linkedTaskIds: linkTargets(entry).map(String)
	};
}

/**
 * Keyword search across the whole Orca log -- tasks, notes (general and
 * task-linked), and device entries -- so a node can draw on what previous
 * tasks learned or recorded rather than seeing only its own task's thread.
 * Ephemeral notes are excluded by default: they are disposable
 * intermediate detail, not durable knowledge worth surfacing to other
 * tasks (Orca Reach §2.2.6).
 *
 * This is a simple substring/term-overlap ranking, not a real search
 * index -- adequate for the log sizes this implementation targets. A
 * deployment with a very large log should replace this with a proper
 * index or the ontology-derivation mechanism flagged as future work in
 * Orca Reach §2.6.
 */
function searchLog(fullLog, { query, tags: tagFilter, includeEphemeral, limit } = {}) {
	limit = limit || 20;

	let candidates = fullLog.filter(isOrca);

	if (!includeEphemeral) {
		candidates = candidates.filter((e) => !(e.properties && e.properties.ephemeral));
	}

	if (tagFilter && tagFilter.length > 0) {
		candidates = candidates.filter((e) => {
			const entryTags = tags(e);
			return tagFilter.some((t) => entryTags.includes(t));
		});
	}

	const terms = (query || "")
		.toLowerCase()
		.split(/\s+/)
		.filter(Boolean);

	// Iterate most-recent-first so that, after a stable sort by score, ties
	// resolve in favor of recency.
	const reversed = candidates.slice().reverse();

	let scored;
	if (terms.length === 0) {
		scored = reversed.map((entry) => ({ entry, score: 0 }));
	} else {
		scored = reversed
			.map((entry) => {
				const content = (entry.content || "").toLowerCase();
				const score = terms.reduce((acc, term) => acc + (content.includes(term) ? 1 : 0), 0);
				return { entry, score };
			})
			.filter((r) => r.score > 0);
	}

	scored.sort((a, b) => b.score - a.score);

	return scored.slice(0, limit).map((r) => formatResult(r.entry));
}

module.exports = { searchLog };
