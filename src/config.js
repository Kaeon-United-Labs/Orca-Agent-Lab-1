import dotenv from 'dotenv';
import crypto from 'node:crypto';

dotenv.config();

const REQUIRED_VARS = [
  'NODE_ID',
  'MONGO_URL',
  'MONGO_DB',
  'MONGO_COLLECTION',
  'LLM_PROVIDER',
  'LLM_MODEL',
  'LLM_API_KEY',
  'UI_PASSWORD',
  'TASK_TIMEOUT_MS',
];

const SUPPORTED_PROVIDERS = ['anthropic', 'openai', 'gemini', 'grok'];

/**
 * Reads and validates all configuration from the environment (populated from
 * the .env file in the working directory). Per spec 2.6, the node fails to
 * start with a descriptive error if any required variable is absent or empty.
 */
export function loadConfig() {
  const missing = REQUIRED_VARS.filter(
    (name) => process.env[name] === undefined || process.env[name].trim() === ''
  );
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}. ` +
        'Define them in a .env file in the working directory (see .env.example).'
    );
  }

  const provider = process.env.LLM_PROVIDER.trim().toLowerCase();
  if (!SUPPORTED_PROVIDERS.includes(provider)) {
    throw new Error(
      `Unrecognized LLM_PROVIDER "${process.env.LLM_PROVIDER}". ` +
        `Supported values: ${SUPPORTED_PROVIDERS.join(', ')}.`
    );
  }

  const taskTimeoutMs = Number(process.env.TASK_TIMEOUT_MS);
  if (!Number.isFinite(taskTimeoutMs) || taskTimeoutMs <= 0) {
    throw new Error(
      `TASK_TIMEOUT_MS must be a positive number of milliseconds, got "${process.env.TASK_TIMEOUT_MS}".`
    );
  }

  return {
    nodeId: process.env.NODE_ID.trim(),
    mongoUrl: process.env.MONGO_URL.trim(),
    mongoDb: process.env.MONGO_DB.trim(),
    mongoCollection: process.env.MONGO_COLLECTION.trim(),
    llmProvider: provider,
    llmModel: process.env.LLM_MODEL.trim(),
    llmApiKey: process.env.LLM_API_KEY.trim(),
    uiPassword: process.env.UI_PASSWORD,
    taskTimeoutMs,
    // Optional with sensible defaults (implementation-defined by the spec).
    port: Number(process.env.PORT) || 3000,
    pollIntervalMs: 5000, // fixed by spec 2.7.3
    // JWT signing secret. If not provided, a random one is generated at boot,
    // which simply invalidates frontend sessions across restarts.
    jwtSecret:
      process.env.JWT_SECRET && process.env.JWT_SECRET.trim() !== ''
        ? process.env.JWT_SECRET
        : crypto.randomBytes(32).toString('hex'),
    cron: Number(process.env.CRON) || null
  };
}
