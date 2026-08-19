"use strict";

function toGeminiContents(messages) {
	const out = [];
	for (const m of messages) {
		if (m.role === "user") {
			out.push({ role: "user", parts: [{ text: m.content }] });
		} else if (m.role === "assistant") {
			const parts = [];
			if (m.content) parts.push({ text: m.content });
			for (const call of m.toolCalls || []) {
				parts.push({ functionCall: { name: call.name, args: call.input } });
			}
			out.push({ role: "model", parts });
		} else if (m.role === "tool") {
			out.push({
				role: "function",
				parts: [{ functionResponse: { name: m.name, response: { result: m.content } } }]
			});
		}
	}
	return out;
}

function toGeminiTools(tools) {
	if (!tools || tools.length === 0) return undefined;
	return [
		{
			functionDeclarations: tools.map((t) => ({
				name: t.name,
				description: t.description,
				parameters: t.inputSchema
			}))
		}
	];
}

async function invoke({ apiKey, model, system, messages, tools }) {
	const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

	const res = await fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			systemInstruction: { parts: [{ text: system }] },
			contents: toGeminiContents(messages),
			tools: toGeminiTools(tools)
		})
	});

	if (!res.ok) {
		throw new Error(`Gemini API error ${res.status}: ${await res.text()}`);
	}

	const data = await res.json();
	const candidate = data.candidates && data.candidates[0];
	const parts = (candidate && candidate.content && candidate.content.parts) || [];

	let content = "";
	const toolCalls = [];
	let callIndex = 0;
	for (const part of parts) {
		if (part.text) content += part.text;
		if (part.functionCall) {
			toolCalls.push({
				id: `${part.functionCall.name}-${callIndex++}`,
				name: part.functionCall.name,
				input: part.functionCall.args || {}
			});
		}
	}

	return { content, toolCalls, stopReason: candidate && candidate.finishReason };
}

module.exports = { invoke };
