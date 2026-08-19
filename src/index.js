"use strict";

const { loadConfig } = require("./config");
const db = require("./db");
const agentLoop = require("./agentLoop");
const server = require("./server");

async function main() {
	const config = loadConfig();

	const collection = await db.connect(config);
	// eslint-disable-next-line no-console
	console.log(`Orca Reach agent "${config.nodeId}" connected to ${config.mongoDb}.${config.mongoCollection}.`);

	const httpServer = server.start(collection, config);

	const controller = new AbortController();
	const loopPromise = agentLoop.start(collection, config, { signal: controller.signal });

	async function shutdown() {
		// eslint-disable-next-line no-console
		console.log("Shutting down...");
		controller.abort();
		await Promise.race([loopPromise, new Promise((resolve) => setTimeout(resolve, 5000))]);
		httpServer.close();
		await db.close();
		process.exit(0);
	}

	process.on("SIGINT", shutdown);
	process.on("SIGTERM", shutdown);
}

main().catch((err) => {
	// eslint-disable-next-line no-console
	console.error("Orca Reach agent failed to start:", err);
	process.exit(1);
});
