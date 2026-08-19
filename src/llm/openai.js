"use strict";

function toOpenAIMessages(system, messages) {
	const out = [{ role: "system", content: system }];
	for (const m of messages) {
		if (m.role === "user") {
			out.push({ role: "user", content: m.content });
		} else if (m.role === "assistant") {
			out.push({
				role: "assistant",
				content: m.content || null,
				...(m.toolCalls && m.toolCalls.length > 0
					? {
						tool_calls: m.toolCalls.map((c) => ({
							id: c.id,
							type: "function",
							function: { name: c.name, arguments: JSON.stringify(c.input) }
						}))
					}
					: {})
			});
		} else if (m.role === "tool") {
			out.push({ role: "tool", tool_call_id: m.toolCallId, content: m.content });
		}
	}
	return out;
}

function toOpenAITools(tools) {
	return (tools || []).map((t) => ({
		type: "function",
		function: { name: t.name, description: t.description, parameters: t.inputSchema }
	}));
}

async function invoke({ apiKey, model, system, messages, tools, baseUrl }) {
	const url = `${baseUrl || "https://api.openai.com/v1"}/chat/completions`;

	const res = await fetch(url, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${apiKey}`
		},
		body: JSON.stringify({
			model,
			messages: toOpenAIMessages(system, messages),
			tools: toOpenAITools(tools)
		})
	});

	if (!res.ok) {
		throw new Error(`OpenAI-compatible API error ${res.status}: ${await res.text()}`);
	}

	const data = await res.json();
	const choice = data.choices[0];
	const message = choice.message;

	const toolCalls = (message.tool_calls || []).map((c) => ({
		id: c.id,
		name: c.function.name,
		input: JSON.parse(c.function.arguments || "{}")
	}));

	return { content: message.content || "", toolCalls, stopReason: choice.finish_reason };
}

module.exports = { invoke };
