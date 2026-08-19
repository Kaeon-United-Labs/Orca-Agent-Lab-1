"use strict";

const fs = require("fs/promises");
const path = require("path");
const SFTPClient = require("ssh2-sftp-client");
const vsp = require("../vsp");
const { findLatestDeviceEntry, resolveAuthMaterial } = require("../devices");

async function openSFTP(fullLog, alias) {
	const deviceEntry = findLatestDeviceEntry(fullLog, alias);
	if (!deviceEntry) {
		throw new Error(`Unknown device disk "${alias}": no registered device with that alias.`);
	}
	const device = deviceEntry.properties.device;
	if (!device.verified) {
		throw new Error(`Device "${alias}" is registered but not verified; cannot use it as a disk.`);
	}

	const sftp = new SFTPClient();
	await sftp.connect({
		host: device.host,
		port: device.port || 22,
		username: device.user,
		...(device.auth.type === "key"
			? { privateKey: resolveAuthMaterial(device.auth) }
			: { password: resolveAuthMaterial(device.auth) })
	});
	return sftp;
}

async function readFile(context, { path: rawPath }) {
	const target = vsp.parse(rawPath);

	if (target.disk === "local") {
		const resolved = vsp.resolveLocalPath(context.config.localDiskRoot, target.path);
		return (await fs.readFile(resolved)).toString("utf8");
	}

	if (target.disk === "http") {
		const res = await fetch(target.url);
		if (!res.ok) throw new Error(`HTTP GET ${target.url} failed with status ${res.status}`);
		return res.text();
	}

	if (target.disk === "device") {
		const sftp = await openSFTP(context.fullLog, target.alias);
		try {
			return (await sftp.get(target.path)).toString("utf8");
		} finally {
			await sftp.end();
		}
	}

	throw new Error(`Unsupported disk for read_file: ${target.disk}`);
}

async function writeFile(context, { path: rawPath, content }) {
	const target = vsp.parse(rawPath);

	if (target.disk === "local") {
		const resolved = vsp.resolveLocalPath(context.config.localDiskRoot, target.path);
		await fs.mkdir(path.dirname(resolved), { recursive: true });
		await fs.writeFile(resolved, content);
		return { path: resolved };
	}

	if (target.disk === "http") {
		const res = await fetch(target.url, { method: "PUT", body: content });
		if (!res.ok) throw new Error(`HTTP PUT ${target.url} failed with status ${res.status}`);
		return { url: target.url, status: res.status };
	}

	if (target.disk === "device") {
		const sftp = await openSFTP(context.fullLog, target.alias);
		try {
			// Ensure the remote directory exists.
			const remoteDir = target.path.slice(0, target.path.lastIndexOf("/")) || "/";
			try {
				await sftp.mkdir(remoteDir, true);
			} catch (_) {
				// Directory likely already exists; sftp.mkdir with recursive
				// still throws in some server implementations for existing dirs.
			}
			await sftp.put(Buffer.from(content), target.path);
			return { path: target.path, device: target.alias };
		} finally {
			await sftp.end();
		}
	}

	throw new Error(`Unsupported disk for write_file: ${target.disk}`);
}

async function listDirectory(context, { path: rawPath }) {
	const target = vsp.parse(rawPath);

	if (target.disk === "local") {
		const resolved = vsp.resolveLocalPath(context.config.localDiskRoot, target.path);
		const entries = await fs.readdir(resolved, { withFileTypes: true });
		return entries.map((e) => ({ name: e.name, type: e.isDirectory() ? "directory" : "file" }));
	}

	if (target.disk === "device") {
		const sftp = await openSFTP(context.fullLog, target.alias);
		try {
			const entries = await sftp.list(target.path);
			return entries.map((e) => ({
				name: e.name,
				type: e.type === "d" ? "directory" : "file",
				size: e.size
			}));
		} finally {
			await sftp.end();
		}
	}

	throw new Error(`list_directory is not supported on disk "${target.disk}".`);
}

module.exports = { readFile, writeFile, listDirectory };
