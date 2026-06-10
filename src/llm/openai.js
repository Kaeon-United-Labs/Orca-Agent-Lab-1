const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

export function createOpenAiAdapter({ model, apiKey, baseUrl = DEFAULT_BASE_URL }) {
  const url = `${baseUrl.replace(/\/$/, '')}/chat/completions`;

  return {
    async *complete(messages, tools) {
      const body = {
        model,
        messages: convertMessages(messages),
        ...(tools && tools.length > 0
          ? {
              tools: tools.map((t) => ({
                type: 'function',
                function: {
                  name: t.name,
                  description: t.description,
                  parameters: t.parameters,
                },
              })),
            }
          : {}),
      };

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const detail = await safeText(response);
        throw new Error(`OpenAI-compatible API error ${response.status}: ${detail}`);
      }

      const data = await response.json();
      const choice = data.choices?.[0];
      const message = choice?.message ?? {};

      if (message.content) {
        yield { type: 'text', text: message.content };
      }
      for (const call of message.tool_calls ?? []) {
        yield {
          type: 'tool_call',
          id: call.id,
          name: call.function?.name,
          args: parseArgs(call.function?.arguments),
        };
      }
      yield { type: 'done', stopReason: choice?.finish_reason ?? 'stop' };
    },
  };
}

function convertMessages(messages) {
  const out = [];
  for (const message of messages) {
    if (message.role === 'system') {
      out.push({ role: 'system', content: message.content });
    } else if (message.role === 'user') {
      out.push({ role: 'user', content: message.content });
    } else if (message.role === 'assistant') {
      const entry = { role: 'assistant', content: message.content || null };
      if (message.toolCalls?.length) {
        entry.tool_calls = message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
        }));
      }
      out.push(entry);
    } else if (message.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: message.toolCallId,
        content: message.content,
      });
    }
  }
  return out;
}

function parseArgs(raw) {
  if (raw == null || raw === '') return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { _raw: raw };
  }
}

async function safeText(response) {
  try {
    return await response.text();
  } catch {
    return '(no body)';
  }
}
