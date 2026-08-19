"use strict";

/**
 * Converts the node's internal generic message format into Anthropic's
 * Messages API format, and back.
 */
function toAnthropicMessages(messages) {
	const out = [];
	for (const m of messages) {
		if (m.role === "user") {
			out.push({ role: "user", content: m.content });
		} else if (m.role === "assistant") {
			const content = [];
			if (m.content) content.push({ type: "text", text: m.content });
			for (const call of m.toolCalls || []) {
				content.push({ type: "tool_use", id: call.id, name: call.name, input: call.input });
			}
			out.push({ role: "assistant", content });
		} else if (m.role === "tool") {
			out.push({
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: m.toolCallId,
						content: m.content
					}
				]
			});
		}
	}
	return out;
}

function toAnthropicTools(tools) {
	return (tools || []).map((t) => ({
		name: t.name,
		description: t.description,
		input_schema: t.inputSchema
	}));
}

async function invoke({ apiKey, model, system, messages, tools }) {
	const res = await fetch("https://api.anthropic.com/v1/messages", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"x-api-key": apiKey,
			"anthropic-version": "2023-06-01"
		},
		body: JSON.stringify({
			model,
			max_tokens: 4096,
			system,
			messages: toAnthropicMessages(messages),
			tools: toAnthropicTools(tools)
		})
	});

	if (!res.ok) {
		throw new Error(`Anthropic API error ${res.status}: ${await res.text()}`);
	}

	const data = await res.json();

	let content = "";
	const toolCalls = [];
	for (const block of data.content || []) {
		if (block.type === "text") content += block.text;
		if (block.type === "tool_use") {
			toolCalls.push({ id: block.id, name: block.name, input: block.input });
		}
	}

	return { content, toolCalls, stopReason: data.stop_reason };
}

module.exports = { invoke };
