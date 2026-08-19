"use strict";

const { Client: SSHClient } = require("ssh2");
const { isDevice } = require("./tags");
const log = require("./log");

/**
 * Device entries follow the same append-only, "most-recent-wins" pattern
 * that base Orca already uses to derive task state from notes: rather than
 * mutating a device entry in place (not permitted -- the log is
 * append-only), an update to a device's verification status or
 * capabilities is written as a *new* orca-device entry carrying the same
 * ID. Readers take the most recent entry with a matching ID as
 * authoritative. This is a natural extension of the ID property protocol,
 * not a new mechanism.
 */
function findLatestDeviceEntry(fullLog, alias) {
	let latest = null;
	for (const entry of fullLog) {
		if (!isDevice(entry)) continue;
		const ids = (entry.properties && entry.properties.id) || [];
		if (ids.includes(alias)) latest = entry;
	}
	return latest;
}

function listDeviceAliases(fullLog) {
	const aliases = new Set();
	for (const entry of fullLog) {
		if (!isDevice(entry)) continue;
		for (const id of (entry.properties && entry.properties.id) || []) aliases.add(id);
	}
	return Array.from(aliases);
}

/**
 * Attempts a live SSH connection with the given credentials. Resolves true
 * on a successful auth handshake, false otherwise. Used to gate whether a
 * self-registered device entry is written as verified (Orca Reach §2.3.2).
 */
function testSSHConnection({ host, port, username, auth }) {
	return new Promise((resolve) => {
		const conn = new SSHClient();
		const timeout = setTimeout(() => {
			conn.end();
			resolve(false);
		}, 10000);

		conn
			.on("ready", () => {
				clearTimeout(timeout);
				conn.end();
				resolve(true);
			})
			.on("error", () => {
				clearTimeout(timeout);
				resolve(false);
			})
			.connect({
				host,
				port: port || 22,
				username,
				...(auth.type === "key"
					? { privateKey: resolveAuthMaterial(auth) }
					: { password: resolveAuthMaterial(auth) })
			});
	});
}

/**
 * Auth material is referenced from the device entry, not embedded in the
 * log (Orca Reach §2.3.1). `ref` names an environment variable holding
 * either the private key contents or the password.
 */
function resolveAuthMaterial(auth) {
	const value = process.env[auth.ref];
	if (!value) {
		throw new Error(
			`Auth reference "${auth.ref}" for device is not set in the environment.`
		);
	}
	return value;
}

/**
 * Registers a device from extracted fields, testing connectivity before
 * committing a verified entry. On failure, writes an unverified entry plus
 * a linked failure note so the condition is visible rather than silently
 * repeated by every future task that needs the device (Orca Reach §2.3.2).
 */
async function registerDevice(collection, { alias, host, port, user, authType, authRef, author, capabilities }) {
	const auth = { type: authType, ref: authRef };
	let verified = false;
	let error = null;
	try {
		verified = await testSSHConnection({ host, port, username: user, auth });
	} catch (e) {
		error = e.message;
	}

	const entry = await log.append(collection, {
		content: `SSH access for ${alias}`,
		primaryTag: "orca-device",
		author,
		extraProperties: {
			id: [alias],
			device: {
				host,
				port: port || 22,
				user,
				auth,
				verified,
				...(capabilities ? { capabilities } : {})
			}
		}
	});

	if (!verified) {
		await log.append(collection, {
			content: `Could not verify SSH access to device "${alias}"${error ? `: ${error}` : "."}`,
			primaryTag: "orca-note",
			subtype: "failure",
			author,
			links: [log.link(entry._id)]
		});
	}

	return { entry, verified };
}

/**
 * Writes a new device entry for `alias` carrying updated capabilities,
 * merged with whatever the previous entry already had.
 */
async function updateDeviceCapabilities(collection, fullLog, alias, newCapabilities, author) {
	const existing = findLatestDeviceEntry(fullLog, alias);
	if (!existing) throw new Error(`Cannot update capabilities: device "${alias}" is not registered.`);

	const device = existing.properties.device;
	const merged = Array.from(new Set([...(device.capabilities || []), ...newCapabilities]));

	return log.append(collection, {
		content: `Updated capabilities for ${alias}`,
		primaryTag: "orca-device",
		author,
		extraProperties: {
			id: [alias],
			device: { ...device, capabilities: merged }
		}
	});
}

module.exports = {
	findLatestDeviceEntry,
	listDeviceAliases,
	registerDevice,
	updateDeviceCapabilities,
	resolveAuthMaterial,
	testSSHConnection
};
