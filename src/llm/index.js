"use strict";

const anthropic = require("./anthropic");
const openai = require("./openai");
const gemini = require("./gemini");

/**
 * Each provider adapter exports a common invoke({apiKey, model, system,
 * messages, tools}) interface returning {content, toolCalls, stopReason}.
 * The rest of the node interacts exclusively with this interface and
 * contains no provider-specific logic (base spec §2.7.2).
 *
 * Grok has no dedicated adapter: it is implemented by pointing the OpenAI
 * adapter at xAI's OpenAI-compatible endpoint, per the base spec.
 */
function getAdapter(provider) {
	switch (provider) {
		case "anthropic":
			return (args) => anthropic.invoke(args);
		case "openai":
			return (args) => openai.invoke(args);
		case "gemini":
			return (args) => gemini.invoke(args);
		case "grok":
			return (args) => openai.invoke({ ...args, baseUrl: "https://api.x.ai/v1" });
		default:
			throw new Error(`Unrecognized LLM provider "${provider}".`);
	}
}

async function invoke(config, { system, messages, tools }) {
	const adapter = getAdapter(config.llmProvider);
	return adapter({ apiKey: config.llmApiKey, model: config.llmModel, system, messages, tools });
}

module.exports = { invoke };
