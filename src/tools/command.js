"use strict";

const { exec } = require("child_process");
const { Client: SSHClient } = require("ssh2");
const { findLatestDeviceEntry, resolveAuthMaterial } = require("../devices");

const DEFAULT_COMMAND_TIMEOUT_MS = 60000;

function runLocal(command, { cwd, stdin, timeoutMs }) {
	return new Promise((resolve) => {
		const child = exec(
			command,
			{ cwd, timeout: timeoutMs || DEFAULT_COMMAND_TIMEOUT_MS, maxBuffer: 10 * 1024 * 1024 },
			(error, stdout, stderr) => {
				resolve({
					exitCode: error ? (typeof error.code === "number" ? error.code : 1) : 0,
					stdout: stdout || "",
					stderr: stderr || "",
					timedOut: Boolean(error && error.killed && error.signal === "SIGTERM")
				});
			}
		);
		if (stdin && child.stdin) {
			child.stdin.write(stdin);
			child.stdin.end();
		}
	});
}

/**
 * A per-task execution session reuses a single authenticated SSH
 * connection per device across all of a task's run_command calls, rather
 * than reconnecting on every call (Orca Reach §2.4.2).
 */
class SSHSessionPool {
	constructor(fullLog) {
		this.fullLog = fullLog;
		this.connections = new Map(); // alias -> Promise<SSHClient>
	}

	async get(alias) {
		if (this.connections.has(alias)) return this.connections.get(alias);

		const connectionPromise = (async () => {
			const deviceEntry = findLatestDeviceEntry(this.fullLog, alias);
			if (!deviceEntry) {
				throw new Error(`Unknown device "${alias}": no registered device with that alias.`);
			}
			const device = deviceEntry.properties.device;
			if (!device.verified) {
				throw new Error(`Device "${alias}" is registered but not verified; cannot execute on it.`);
			}

			return new Promise((resolve, reject) => {
				const conn = new SSHClient();
				conn
					.on("ready", () => resolve(conn))
					.on("error", (err) =>
						reject(new Error(`SSH connection to device "${alias}" failed: ${err.message}`))
					)
					.connect({
						host: device.host,
						port: device.port || 22,
						username: device.user,
						...(device.auth.type === "key"
							? { privateKey: resolveAuthMaterial(device.auth) }
							: { password: resolveAuthMaterial(device.auth) })
					});
			});
		})();

		this.connections.set(alias, connectionPromise);
		return connectionPromise;
	}

	async closeAll() {
		for (const connPromise of this.connections.values()) {
			try {
				const conn = await connPromise;
				conn.end();
			} catch (_) {
				// Connection never succeeded; nothing to close.
			}
		}
		this.connections.clear();
	}
}

function runRemote(conn, command, { cwd, stdin, timeoutMs }) {
	const fullCommand = cwd ? `cd ${JSON.stringify(cwd)} && ${command}` : command;

	return new Promise((resolve, reject) => {
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			resolve({ exitCode: null, stdout: "", stderr: "", timedOut: true });
		}, timeoutMs || DEFAULT_COMMAND_TIMEOUT_MS);

		conn.exec(fullCommand, (err, stream) => {
			if (err) {
				clearTimeout(timer);
				reject(err);
				return;
			}

			let stdout = "";
			let stderr = "";

			stream
				.on("close", (code) => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					resolve({ exitCode: code, stdout, stderr, timedOut: false });
				})
				.on("data", (data) => {
					stdout += data.toString("utf8");
				})
				.stderr.on("data", (data) => {
					stderr += data.toString("utf8");
				});

			if (stdin) {
				stream.write(stdin);
				stream.end();
			}
		});
	});
}

/**
 * Unified command execution: `on` omitted runs locally on the host running
 * this node; `on` present resolves the named device and runs over SSH.
 * Both return the same shape (Orca Reach §2.4.2).
 */
async function runCommand(context, { command, on, cwd, stdin, timeoutMs }) {
	if (!on) {
		return runLocal(command, { cwd, stdin, timeoutMs });
	}

	const conn = await context.sshSessions.get(on);
	try {
		return await runRemote(conn, command, { cwd, stdin, timeoutMs });
	} catch (err) {
		throw new Error(`Command on device "${on}" failed: ${err.message}`);
	}
}

module.exports = { runCommand, SSHSessionPool };
