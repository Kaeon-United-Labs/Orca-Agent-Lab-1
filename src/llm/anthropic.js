const API_URL = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2023-06-01';

export function createAnthropicAdapter({ model, apiKey }) {
  return {
    async *complete(messages, tools) {
      const { system, anthropicMessages } = convertMessages(messages);

      const body = {
        model,
        max_tokens: 4096,
        messages: anthropicMessages,
        ...(system ? { system } : {}),
        ...(tools && tools.length > 0
          ? {
              tools: tools.map((t) => ({
                name: t.name,
                description: t.description,
                input_schema: t.parameters,
              })),
            }
          : {}),
      };

      const response = await fetch(API_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': API_VERSION,
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const detail = await safeText(response);
        throw new Error(`Anthropic API error ${response.status}: ${detail}`);
      }

      const data = await response.json();
      for (const block of data.content ?? []) {
        if (block.type === 'text' && block.text) {
          yield { type: 'text', text: block.text };
        } else if (block.type === 'tool_use') {
          yield { type: 'tool_call', id: block.id, name: block.name, args: block.input ?? {} };
        }
      }
      yield { type: 'done', stopReason: data.stop_reason ?? 'end_turn' };
    },
  };
}

function convertMessages(messages) {
  let system = null;
  const out = [];

  for (const message of messages) {
    if (message.role === 'system') {
      system = system ? `${system}\n\n${message.content}` : message.content;
    } else if (message.role === 'user') {
      out.push({ role: 'user', content: message.content });
    } else if (message.role === 'assistant') {
      const blocks = [];
      if (message.content) blocks.push({ type: 'text', text: message.content });
      for (const call of message.toolCalls ?? []) {
        blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args ?? {} });
      }
      if (blocks.length > 0) out.push({ role: 'assistant', content: blocks });
    } else if (message.role === 'tool') {
      const block = {
        type: 'tool_result',
        tool_use_id: message.toolCallId,
        content: message.content,
      };
      // Anthropic requires alternating roles: fold consecutive tool results
      // into a single user message.
      const last = out[out.length - 1];
      if (last && last.role === 'user' && Array.isArray(last.content)) {
        last.content.push(block);
      } else {
        out.push({ role: 'user', content: [block] });
      }
    }
  }

  return { system, anthropicMessages: out };
}

async function safeText(response) {
  try {
    return await response.text();
  } catch {
    return '(no body)';
  }
}
