"use strict";

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

/**
 * Manages open streams for a single execution session. The underlying HTTP
 * response is consumed continuously in the background and buffered to a
 * scratch file, independent of whether or when the model calls
 * stream_read (Orca Reach §2.4.4). A checkpoint note can record a
 * streamId and last-read position so a resuming node's stream_read calls
 * pick up the buffered tail; note that if the node process itself
 * restarts, the background fetch is gone and the stream status will read
 * as "closed" -- a resuming node must reopen it in that case. Fully
 * surviving a node restart mid-stream is left as future work.
 */
class StreamManager {
	constructor(scratchDir) {
		this.scratchDir = scratchDir;
		this.streams = new Map(); // streamId -> { filePath, status, abortController }
	}

	async open({ request, headers, body }) {
		await fsp.mkdir(this.scratchDir, { recursive: true });
		const streamId = crypto.randomUUID();
		const filePath = path.join(this.scratchDir, `${streamId}.buf`);
		await fsp.writeFile(filePath, "");

		const abortController = new AbortController();
		const record = { filePath, status: "open", abortController };
		this.streams.set(streamId, record);

		(async () => {
			try {
				const res = await fetch(request.uri, {
					method: request.method,
					headers: headers || {},
					body: body !== undefined ? body : undefined,
					signal: abortController.signal
				});
				if (!res.body) {
					record.status = "closed";
					return;
				}
				const reader = res.body.getReader();
				const decoder = new TextDecoder();
				const fd = await fsp.open(filePath, "a");
				try {
					// eslint-disable-next-line no-constant-condition
					while (true) {
						const { done, value } = await reader.read();
						if (done) break;
						await fd.write(decoder.decode(value, { stream: true }));
					}
				} finally {
					await fd.close();
				}
				record.status = "closed";
			} catch (err) {
				record.status = "error";
				record.error = err.message;
			}
		})();

		return streamId;
	}

	async read(streamId, since) {
		const record = this.streams.get(streamId);
		if (!record) throw new Error(`Unknown streamId "${streamId}".`);

		const start = since || 0;
		const stat = await fsp.stat(record.filePath);
		const end = stat.size;

		let chunk = "";
		if (end > start) {
			const fd = await fsp.open(record.filePath, "r");
			try {
				const buffer = Buffer.alloc(end - start);
				await fd.read(buffer, 0, end - start, start);
				chunk = buffer.toString("utf8");
			} finally {
				await fd.close();
			}
		}

		return { chunk, position: end, status: record.status };
	}

	close(streamId) {
		const record = this.streams.get(streamId);
		if (!record) return;
		record.abortController.abort();
		this.streams.delete(streamId);
	}

	closeAll() {
		for (const streamId of Array.from(this.streams.keys())) this.close(streamId);
	}
}

module.exports = { StreamManager };
