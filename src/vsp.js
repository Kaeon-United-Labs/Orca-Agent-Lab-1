"use strict";

const path = require("path");

/**
 * Parses a Virtual System Path into a disk descriptor.
 *
 *   "relative/path.txt"                        -> local disk, relative path
 *   "/absolute/path.txt"                       -> local disk, absolute path
 *   "fieldbox:///home/pi/video.mp4"            -> device disk "fieldbox"
 *   "https://example.com/file.json"            -> http(s) disk
 *
 * Device aliases are resolved dynamically against the log's registered
 * orca-device entries (see devices.js) rather than a fixed disk list, so
 * any device registered at runtime is immediately addressable.
 */
function parse(vsp) {
	const match = /^([a-zA-Z0-9_-]+):\/\/(.*)$/.exec(vsp);
	if (!match) {
		return { disk: "local", path: vsp };
	}

	const alias = match[1];
	const rest = match[2];

	if (alias === "http" || alias === "https") {
		return { disk: "http", url: `${alias}://${rest}` };
	}

	if (alias === "local") {
		return { disk: "local", path: rest };
	}

	// Anything else is assumed to be a registered device alias. Resolution
	// against the actual device entry (and the error if it isn't
	// registered) happens where the disk is used, since that's where the
	// current log snapshot is available.
	return { disk: "device", alias, path: rest.startsWith("/") ? rest : `/${rest}` };
}

function resolveLocalPath(localDiskRoot, relativeOrAbsolute) {
	if (path.isAbsolute(relativeOrAbsolute)) return relativeOrAbsolute;
	return path.join(localDiskRoot, relativeOrAbsolute);
}

module.exports = { parse, resolveLocalPath };
