import test from 'node:test';
import assert from 'node:assert/strict';
import { Agent } from '../src/agent.js';
import { executeTask } from '../src/executor.js';

/** In-memory stand-in for EventLog with identical append/read semantics. */
class MemoryLog {
  constructor(nodeId) {
    this.nodeId = nodeId;
    this.entries = [];
    this.seq = 0;
  }
  async readAll() {
    return [...this.entries];
  }
  async append({ content, tags, links, author }) {
    this.seq += 1;
    const entry = {
      _id: `mem-${String(this.seq).padStart(4, '0')}`,
      content: String(content),
      properties: {
        ...(tags?.length ? { tags } : {}),
        ...(links?.length ? { links } : {}),
        metadata: { author: author ?? this.nodeId, time: Date.now() },
      },
    };
    this.entries.push(entry);
    return entry;
  }
  async appendTask(content, author) {
    return this.append({ content, tags: ['task'], author });
  }
  async appendNote(content, { subtype = null, taskId = null, author } = {}) {
    const tags = subtype ? ['note', subtype] : ['note'];
    const links = taskId ? [{ target: taskId }] : undefined;
    return this.append({ content, tags, links, author });
  }
}

function stubAdapter(events) {
  return {
    async *complete() {
      const batch = events.shift() ?? [{ type: 'text', text: 'OUTCOME: FAILURE\nout of script' }, { type: 'done' }];
      yield* batch;
    },
  };
}

const silent = { log() {}, error() {} };

function makeAgent(log, adapter, overrides = {}) {
  return new Agent({
    config: {
      nodeId: 'node-test',
      pollIntervalMs: 10,
      taskTimeoutMs: 5000,
      ...overrides,
    },
    log,
    adapter,
    logger: silent,
  });
}

test('agent claims the oldest task, runs the tool loop, and reports completion', async () => {
  const log = new MemoryLog('node-test');
  await log.appendTask('say hello into hello.txt', 'human-operator');

  const adapter = stubAdapter([
    [
      { type: 'tool_call', id: 'c1', name: 'append_log_entry', args: { content: 'starting work' } },
      { type: 'done', stopReason: 'tool_use' },
    ],
    [
      { type: 'text', text: 'OUTCOME: SUCCESS\nWrote the greeting.' },
      { type: 'done', stopReason: 'end_turn' },
    ],
  ]);

  const agent = makeAgent(log, adapter);
  await agent.cycle();

  const tags = log.entries.map((e) => e.properties.tags.join(','));
  assert.deepEqual(tags, ['task', 'note,claim', 'note', 'note,completion']);
  const completion = log.entries.at(-1);
  assert.equal(completion.content, 'Wrote the greeting.');
  assert.equal(completion.properties.metadata.author, 'node-test');
});

test('agent reports failure when the model says so', async () => {
  const log = new MemoryLog('node-test');
  await log.appendTask('impossible thing', 'human-operator');
  const adapter = stubAdapter([
    [{ type: 'text', text: 'OUTCOME: FAILURE\nCould not do it.' }, { type: 'done' }],
  ]);
  await makeAgent(log, adapter).cycle();
  assert.deepEqual(log.entries.at(-1).properties.tags, ['note', 'failure']);
});

test('a missing OUTCOME marker is treated as failure, not success', async () => {
  const log = new MemoryLog('node-test');
  await log.appendTask('vague thing', 'human-operator');
  const adapter = stubAdapter([
    [{ type: 'text', text: 'All done, probably!' }, { type: 'done' }],
  ]);
  await makeAgent(log, adapter).cycle();
  assert.deepEqual(log.entries.at(-1).properties.tags, ['note', 'failure']);
});

test('agent releases when another claim appears earlier in the log', async () => {
  const log = new MemoryLog('node-test');
  const task = await log.appendTask('contested task', 'human-operator');

  // Simulate a rival claim landing between our read and our claim by
  // wrapping appendNote: the rival's claim is inserted just before ours.
  const originalAppendNote = log.appendNote.bind(log);
  let injected = false;
  log.appendNote = async (content, opts) => {
    if (!injected && opts?.subtype === 'claim') {
      injected = true;
      await originalAppendNote('rival claim', {
        subtype: 'claim',
        taskId: task._id,
        author: 'node-rival',
      });
    }
    return originalAppendNote(content, opts);
  };

  let llmCalled = false;
  const adapter = {
    async *complete() {
      llmCalled = true;
      yield { type: 'done' };
    },
  };

  await makeAgent(log, adapter).cycle();
  assert.equal(llmCalled, false, 'LLM must not run without a standing claim');
  const last = log.entries.at(-1);
  assert.deepEqual(last.properties.tags, ['note', 'release']);
  assert.equal(last.properties.metadata.author, 'node-test');
});

test('stuck claims are released with a link to the stale claim note', async () => {
  const log = new MemoryLog('node-test');
  const task = await log.appendTask('long-running', 'human-operator');
  const stale = await log.appendNote('claiming', {
    subtype: 'claim',
    taskId: task._id,
    author: 'node-other',
  });
  stale.properties.metadata.time = Date.now() - 60_000;

  const adapter = {
    async *complete() {
      yield { type: 'text', text: 'OUTCOME: SUCCESS\nDone after recovery.' };
      yield { type: 'done' };
    },
  };
  const agent = makeAgent(log, adapter, { taskTimeoutMs: 30_000 });
  await agent.cycle();

  const release = log.entries.find((e) => e.properties.tags?.[1] === 'release');
  assert.ok(release, 'recovery release was appended');
  const targets = release.properties.links.map((l) => String(l.target));
  assert.ok(targets.includes(String(task._id)));
  assert.ok(targets.includes(String(stale._id)));
  // After recovery the task became claimable, so this same cycle claimed
  // and completed it.
  assert.deepEqual(log.entries.at(-1).properties.tags, ['note', 'completion']);
});

test('execution times out and a failure note is appended', async () => {
  const log = new MemoryLog('node-test');
  await log.appendTask('never finishes', 'human-operator');
  const adapter = {
    async *complete() {
      await new Promise((resolve) => setTimeout(resolve, 200));
      yield { type: 'tool_call', id: 'x', name: 'append_log_entry', args: { content: 'still going' } };
      yield { type: 'done' };
    },
  };
  const agent = makeAgent(log, adapter, { taskTimeoutMs: 120 });
  await agent.cycle();
  const last = log.entries.at(-1);
  assert.deepEqual(last.properties.tags, ['note', 'failure']);
  assert.match(last.content, /timed out|TASK_TIMEOUT_MS/i);
});

test('executor tools: write_file then read_file round-trip', async () => {
  const log = new MemoryLog('node-test');
  const task = { id: 'mem-task', content: 'file round trip' };
  const filePath = `/tmp/orca-test-${process.pid}.txt`;
  const adapter = stubAdapter([
    [
      { type: 'tool_call', id: 'w', name: 'write_file', args: { path: filePath, content: 'ping' } },
      { type: 'done' },
    ],
    [
      { type: 'tool_call', id: 'r', name: 'read_file', args: { path: filePath } },
      { type: 'done' },
    ],
    [{ type: 'text', text: 'OUTCOME: SUCCESS\nRound trip ok.' }, { type: 'done' }],
  ]);
  const outcome = await executeTask({
    task,
    adapter,
    log,
    nodeId: 'node-test',
    deadline: Date.now() + 5000,
  });
  assert.equal(outcome.status, 'complete');
});
