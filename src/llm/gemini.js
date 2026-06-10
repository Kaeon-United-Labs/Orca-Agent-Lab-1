const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

export function createGeminiAdapter({ model, apiKey }) {
  let callCounter = 0;

  return {
    async *complete(messages, tools) {
      const { systemInstruction, contents } = convertMessages(messages);

      const body = {
        contents,
        ...(systemInstruction
          ? { systemInstruction: { parts: [{ text: systemInstruction }] } }
          : {}),
        ...(tools && tools.length > 0
          ? {
              tools: [
                {
                  functionDeclarations: tools.map((t) => ({
                    name: t.name,
                    description: t.description,
                    parameters: stripUnsupportedSchemaKeys(t.parameters),
                  })),
                },
              ],
            }
          : {}),
      };

      const url = `${BASE_URL}/${encodeURIComponent(model)}:generateContent`;
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const detail = await safeText(response);
        throw new Error(`Gemini API error ${response.status}: ${detail}`);
      }

      const data = await response.json();
      const candidate = data.candidates?.[0];
      let sawToolCall = false;

      for (const part of candidate?.content?.parts ?? []) {
        if (part.text) {
          yield { type: 'text', text: part.text };
        } else if (part.functionCall) {
          sawToolCall = true;
          // Gemini does not assign tool-call ids; synthesize stable ones.
          callCounter += 1;
          yield {
            type: 'tool_call',
            id: `${part.functionCall.name}-${callCounter}`,
            name: part.functionCall.name,
            args: part.functionCall.args ?? {},
          };
        }
      }

      yield {
        type: 'done',
        stopReason: sawToolCall ? 'tool_use' : candidate?.finishReason ?? 'stop',
      };
    },
  };
}

function convertMessages(messages) {
  let systemInstruction = null;
  const contents = [];

  const push = (role, part) => {
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      last.parts.push(part);
    } else {
      contents.push({ role, parts: [part] });
    }
  };

  for (const message of messages) {
    if (message.role === 'system') {
      systemInstruction = systemInstruction
        ? `${systemInstruction}\n\n${message.content}`
        : message.content;
    } else if (message.role === 'user') {
      push('user', { text: message.content });
    } else if (message.role === 'assistant') {
      if (message.content) push('model', { text: message.content });
      for (const call of message.toolCalls ?? []) {
        push('model', { functionCall: { name: call.name, args: call.args ?? {} } });
      }
    } else if (message.role === 'tool') {
      push('user', {
        functionResponse: {
          name: message.name,
          response: { result: message.content },
        },
      });
    }
  }

  return { systemInstruction, contents };
}

/** Gemini accepts an OpenAPI-style schema subset; drop unsupported keys. */
function stripUnsupportedSchemaKeys(schema) {
  if (schema == null || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(stripUnsupportedSchemaKeys);
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'additionalProperties' || key === '$schema' || key === 'default') continue;
    out[key] = stripUnsupportedSchemaKeys(value);
  }
  return out;
}

async function safeText(response) {
  try {
    return await response.text();
  } catch {
    return '(no body)';
  }
}
