import { promises as fs } from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';

const MAX_ITERATIONS = 50;
const MAX_TOOL_OUTPUT_CHARS = 24_000;
const SHELL_HARD_LIMIT_MS = 120_000;

const TOOL_DEFINITIONS = [
  {
    name: 'read_file',
    description: 'Read the contents of a file at a given path.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path of the file to read.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description:
      'Write content to a file at a given path, creating parent directories as needed. Overwrites any existing file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path of the file to write.' },
        content: { type: 'string', description: 'Content to write to the file.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'run_shell_command',
    description: 'Execute a shell command and return its standard output and standard error.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The shell command to execute.' },
      },
      required: ['command'],
    },
  },
  {
    name: 'append_log_entry',
    description:
      'Append a general progress note to the shared event log, linked to the current task. Use this to record progress or intermediate state.',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'The note text to append to the log.' },
      },
      required: ['content'],
    },
  },
];

function buildSystemPrompt(nodeId) {
  return [
    `You are an autonomous Orca Agent node. Your node identifier is "${nodeId}".`,
    'You have claimed a task from a shared event log and must now carry it out.',
    '',
    'Available tools:',
    '- read_file: read the contents of a file at a given path.',
    '- write_file: write content to a file at a given path.',
    '- run_shell_command: execute a shell command and return its output.',
    '- append_log_entry: append a general progress note to the shared event log.',
    '',
    'Work step by step, using tools as needed. You may use append_log_entry to',
    'record meaningful progress or intermediate state.',
    '',
    'When you are finished, reply WITHOUT calling any tools. Your final message',
    'must begin with exactly one of the following lines:',
    '  OUTCOME: SUCCESS',
    '  OUTCOME: FAILURE',
    'followed by a concise natural-language description of the outcome.',
    '',
    'Report outcomes honestly. If you could not complete the task, were blocked,',
    'or are unsure whether the work actually succeeded, report OUTCOME: FAILURE',
    'and explain why. Never claim success for work you did not verifiably do.',
  ].join('\n');
}

/**
 * Runs the LLM tool-use loop for a claimed task (spec 2.7.6).
 *
 * Returns { status: 'complete' | 'failed', summary } once the model signals
 * an outcome, the iteration cap is hit, or the deadline passes. The caller
 * (the agent loop) is responsible for appending the corresponding completion
 * or failure note; this keeps outcome reporting in one place.
 */
export async function executeTask({ task, adapter, log, nodeId, deadline }) {
  const messages = [
    { role: 'system', content: buildSystemPrompt(nodeId) },
    { role: 'user', content: `Task:\n${task.content}` },
  ];

  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration += 1) {
    if (Date.now() >= deadline) {
      return { status: 'failed', summary: 'Execution timed out before completion.' };
    }

    let text = '';
    const toolCalls = [];
    for await (const event of adapter.complete(messages, TOOL_DEFINITIONS)) {
      if (event.type === 'text') text += event.text;
      else if (event.type === 'tool_call') toolCalls.push(event);
      // 'done' carries no payload the loop needs beyond ending the stream.
    }

    messages.push({
      role: 'assistant',
      content: text,
      toolCalls: toolCalls.map(({ id, name, args }) => ({ id, name, args })),
    });

    if (toolCalls.length === 0) {
      return parseOutcome(text);
    }

    for (const call of toolCalls) {
      if (Date.now() >= deadline) {
        return { status: 'failed', summary: 'Execution timed out before completion.' };
      }
      const result = await runTool(call, { log, task, nodeId, deadline });
      messages.push({
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content: truncate(result),
      });
    }
  }

  return {
    status: 'failed',
    summary: `Execution exceeded the maximum of ${MAX_ITERATIONS} model iterations without reaching an outcome.`,
  };
}

function parseOutcome(text) {
  const trimmed = (text ?? '').trim();
  const match = trimmed.match(/^OUTCOME:\s*(SUCCESS|FAILURE)\s*/i);
  if (!match) {
    // The model ended its turn without the required marker; treat as failure
    // rather than guessing success (spec 2.7.6: no hallucinated success).
    return {
      status: 'failed',
      summary:
        `Model ended without a valid OUTCOME marker. Final message: ${trimmed || '(empty)'}`,
    };
  }
  const status = match[1].toUpperCase() === 'SUCCESS' ? 'complete' : 'failed';
  const summary = trimmed.slice(match[0].length).trim() || '(no details provided)';
  return { status, summary };
}

async function runTool(call, context) {
  try {
    switch (call.name) {
      case 'read_file':
        return await toolReadFile(call.args);
      case 'write_file':
        return await toolWriteFile(call.args);
      case 'run_shell_command':
        return await toolRunShell(call.args, context.deadline);
      case 'append_log_entry':
        return await toolAppendLogEntry(call.args, context);
      default:
        return `Error: unknown tool "${call.name}".`;
    }
  } catch (error) {
    return `Error: ${error.message}`;
  }
}

async function toolReadFile(args) {
  if (!args?.path) return 'Error: "path" is required.';
  return fs.readFile(String(args.path), 'utf8');
}

async function toolWriteFile(args) {
  if (!args?.path) return 'Error: "path" is required.';
  const filePath = String(args.path);
  await fs.mkdir(path.dirname(path.resolve(filePath)), { recursive: true });
  await fs.writeFile(filePath, String(args.content ?? ''), 'utf8');
  return `Wrote ${Buffer.byteLength(String(args.content ?? ''))} bytes to ${filePath}.`;
}

function toolRunShell(args, deadline) {
  if (!args?.command) return Promise.resolve('Error: "command" is required.');
  const remaining = Math.max(1000, deadline - Date.now());
  const timeout = Math.min(remaining, SHELL_HARD_LIMIT_MS);
  return new Promise((resolve) => {
    exec(
      String(args.command),
      { timeout, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const parts = [];
        if (stdout) parts.push(`stdout:\n${stdout}`);
        if (stderr) parts.push(`stderr:\n${stderr}`);
        if (error) {
          parts.push(
            error.killed
              ? `Command terminated after ${timeout}ms.`
              : `Exit code: ${error.code ?? 'unknown'}`
          );
        } else {
          parts.push('Exit code: 0');
        }
        resolve(parts.join('\n\n'));
      }
    );
  });
}

async function toolAppendLogEntry(args, { log, task }) {
  if (!args?.content) return 'Error: "content" is required.';
  // General note (no subtype tag) linked to the task in progress; general
  // notes are never authoritative over task state (spec 2.2.2).
  const entry = await log.appendNote(String(args.content), { taskId: task.id });
  return `Appended general note ${entry._id} to the log.`;
}

function truncate(text) {
  const value = String(text ?? '');
  if (value.length <= MAX_TOOL_OUTPUT_CHARS) return value;
  return `${value.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…[truncated ${value.length - MAX_TOOL_OUTPUT_CHARS} characters]`;
}
