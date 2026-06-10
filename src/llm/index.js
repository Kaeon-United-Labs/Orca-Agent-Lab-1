import { createAnthropicAdapter } from './anthropic.js';
import { createOpenAiAdapter } from './openai.js';
import { createGeminiAdapter } from './gemini.js';

/**
 * Common adapter interface (spec 2.7.2)
 * -------------------------------------
 * Every adapter exposes:
 *
 *   complete(messages, tools) -> AsyncIterable<event>
 *
 * where `messages` is a provider-neutral history:
 *   { role: 'system',    content }
 *   { role: 'user',      content }
 *   { role: 'assistant', content, toolCalls?: [{ id, name, args }] }
 *   { role: 'tool',      toolCallId, name, content }
 *
 * `tools` is a list of { name, description, parameters } with JSON Schema
 * parameters, and the yielded events are normalized to:
 *   { type: 'text', text }
 *   { type: 'tool_call', id, name, args }
 *   { type: 'done', stopReason }
 *
 * The rest of the node interacts exclusively with this interface and
 * contains no provider-specific logic.
 */
export function createLlmAdapter(config) {
  const { llmProvider, llmModel, llmApiKey } = config;
  switch (llmProvider) {
    case 'anthropic':
      return createAnthropicAdapter({ model: llmModel, apiKey: llmApiKey });
    case 'openai':
      return createOpenAiAdapter({ model: llmModel, apiKey: llmApiKey });
    case 'grok':
      // Grok is the OpenAI adapter pointed at the x.ai endpoint (spec 2.7.2).
      return createOpenAiAdapter({
        model: llmModel,
        apiKey: llmApiKey,
        baseUrl: 'https://api.x.ai/v1',
      });
    case 'gemini':
      return createGeminiAdapter({ model: llmModel, apiKey: llmApiKey });
    default:
      // loadConfig() already rejects unknown providers; this is a safeguard.
      throw new Error(`Unrecognized LLM provider "${llmProvider}".`);
  }
}
