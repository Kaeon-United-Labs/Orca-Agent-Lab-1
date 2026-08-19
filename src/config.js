"use strict";

require("dotenv").config();

const REQUIRED_VARS = [
	"NODE_ID",
	"MONGO_URL",
	"MONGO_DB",
	"MONGO_COLLECTION",
	"LLM_PROVIDER",
	"LLM_MODEL",
	"LLM_API_KEY",
	"UI_PASSWORD",
	"TASK_TIMEOUT_MS"
];

const VALID_PROVIDERS = new Set(["anthropic", "openai", "gemini", "grok"]);

function loadConfig() {
	const missing = REQUIRED_VARS.filter((name) => {
		const value = process.env[name];
		return value === undefined || value === "";
	});

	if (missing.length > 0) {
		// eslint-disable-next-line no-console
		console.error(
			`Orca Reach agent cannot start. Missing required environment variable(s): ${missing.join(", ")}.\n` +
			"See .env.example for the full list of required configuration."
		);
		process.exit(1);
	}

	const provider = process.env.LLM_PROVIDER.trim().toLowerCase();
	if (!VALID_PROVIDERS.has(provider)) {
		// eslint-disable-next-line no-console
		console.error(
			`Orca Reach agent cannot start. LLM_PROVIDER "${process.env.LLM_PROVIDER}" is not recognized. ` +
			`Must be one of: ${Array.from(VALID_PROVIDERS).join(", ")}.`
		);
		process.exit(1);
	}

	const taskTimeoutMs = Number(process.env.TASK_TIMEOUT_MS);
	if (!Number.isFinite(taskTimeoutMs) || taskTimeoutMs <= 0) {
		// eslint-disable-next-line no-console
		console.error("Orca Reach agent cannot start. TASK_TIMEOUT_MS must be a positive number.");
		process.exit(1);
	}

	return {
		nodeId: process.env.NODE_ID,

		mongoUrl: process.env.MONGO_URL,
		mongoDb: process.env.MONGO_DB,
		mongoCollection: process.env.MONGO_COLLECTION,

		llmProvider: provider,
		llmModel: process.env.LLM_MODEL,
		llmApiKey: process.env.LLM_API_KEY,

		uiPassword: process.env.UI_PASSWORD,

		taskTimeoutMs,

		// Orca Reach extensions (optional, with defaults)
		maxTaskDepth: Number(process.env.MAX_TASK_DEPTH || 5),
		pollIntervalMs: Number(process.env.POLL_INTERVAL_MS || 5000),
		port: Number(process.env.PORT || 3000),
		localDiskRoot: process.env.LOCAL_DISK_ROOT || process.cwd(),

		// Generated at process start. Sessions do not need to survive a restart,
		// so a random per-process secret is sufficient and avoids requiring yet
		// another mandatory env var.
		jwtSecret: require("crypto").randomBytes(32).toString("hex")
	};
}

module.exports = { loadConfig };
