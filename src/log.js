"use strict";

const { buildTags } = require("./tags");

/**
 * Append a single AEF entry to the log. The log is append-only: this is the
 * only write primitive nodes should use, including for "updating" a device
 * entry (see devices.js) -- state changes are always new entries, never
 * mutations of existing ones.
 */
async function append(collection, { content, primaryTag, subtype, links, author, extraProperties }) {
	const doc = {
		content,
		properties: {
			tags: buildTags(primaryTag, subtype),
			...(links && links.length > 0 ? { links } : {}),
			metadata: {
				author,
				time: Date.now()
			},
			...(extraProperties || {})
		}
	};
	const result = await collection.insertOne(doc);
	return { _id: result.insertedId, ...doc };
}

function link(targetId, extraProperties) {
	return { target: targetId, ...(extraProperties ? { properties: extraProperties } : {}) };
}

/**
 * Fetch the full log, in insertion order.
 *
 * This implementation reads the whole collection on every poll, which is
 * adequate for the scale this reference implementation targets. Orca Reach
 * checkpointing/ephemeral-note conventions exist in part to keep this
 * bounded as tasks grow long; a production deployment operating over a
 * very large log should replace this with an incremental read (tracking
 * the last-seen _id) plus a materialized state cache.
 */
async function fetchAll(collection) {
	return collection.find({}).sort({ _id: 1 }).toArray();
}

module.exports = { append, link, fetchAll };
