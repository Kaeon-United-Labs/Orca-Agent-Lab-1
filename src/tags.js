"use strict";

/**
 * All Orca log entries carry the "orca" tag in addition to their primary
 * type tag. The primary tag always comes first, "orca" always comes second,
 * and any further classifying (e.g. note subtype) tags follow.
 *
 *   ["orca-task", "orca"]
 *   ["orca-note", "orca", "claim"]
 *   ["orca-device", "orca"]
 */
function buildTags(primaryTag, subtype) {
	const tags = [primaryTag, "orca"];
	if (subtype) tags.push(subtype);
	return tags;
}

function tags(entry) {
	return (entry.properties && entry.properties.tags) || [];
}

function primaryTag(entry) {
	return tags(entry)[0] || null;
}

function subtype(entry) {
	// The subtype, when present, is the tag following "orca".
	const t = tags(entry);
	const orcaIndex = t.indexOf("orca");
	if (orcaIndex === -1) return null;
	return t[orcaIndex + 1] || null;
}

function isOrca(entry) {
	return tags(entry).includes("orca");
}

function isTask(entry) {
	return isOrca(entry) && primaryTag(entry) === "orca-task";
}

function isNote(entry) {
	return isOrca(entry) && primaryTag(entry) === "orca-note";
}

function isDevice(entry) {
	return isOrca(entry) && primaryTag(entry) === "orca-device";
}

function linkTargets(entry) {
	const links = (entry.properties && entry.properties.links) || [];
	return links.map((link) => link.target).filter(Boolean);
}

// Authoritative note subtypes for the purpose of deriving task state, per
// base Orca. "checkpoint" is deliberately excluded: it is informational
// (Orca Reach §2.2.5) and does not itself change task state.
const AUTHORITATIVE_NOTE_SUBTYPES = new Set([
	"claim",
	"completion",
	"failure",
	"release",
	"decomposition"
]);

function isAuthoritative(entry) {
	return isNote(entry) && AUTHORITATIVE_NOTE_SUBTYPES.has(subtype(entry));
}

module.exports = {
	buildTags,
	tags,
	primaryTag,
	subtype,
	isOrca,
	isTask,
	isNote,
	isDevice,
	linkTargets,
	isAuthoritative,
	AUTHORITATIVE_NOTE_SUBTYPES
};
