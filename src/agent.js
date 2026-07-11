import { deriveTasks, selectOldestUnclaimed, claimStands, findStuckClaims } from './state.js';
import { executeTask } from './executor.js';
import { idString } from './log.js';

/**
 * The agent loop. One cycle every `pollIntervalMs` (fixed at 5s, spec 2.7.3),
 * strictly sequential: at most one task executes at a time, and a new poll
 * cycle does not begin until the current task has been resolved (spec 2.7.8).
 * The LLM is invoked only inside executeTask, after a claim has been
 * established (spec 2.7.5).
 */
export class Agent {
  constructor({ config, log, adapter, logger = console }) {
    this.config = config;
    this.log = log;
    this.adapter = adapter;
    this.logger = logger;
    this.running = false;
    this.stopped = Promise.resolve();
  }

  start() {
    this.running = true;
    this.stopped = this.runLoop();
  }

  async stop() {
    this.running = false;
    await this.stopped;
  }

  async runLoop() {
    this.logger.log(`[agent] node "${this.config.nodeId}" polling every ${this.config.pollIntervalMs}ms`);
    while (this.running) {
      try {
        await this.cycle();
      } catch (error) {
        this.logger.error('[agent] cycle failed:', error);
      }
      await sleep(this.config.pollIntervalMs);
    }
  }

  async cycle() {
    // 2.3.2 — poll the log and update the view of task states.
    const entries = await this.log.readAll();
    let tasks = deriveTasks(entries);

    // 2.7.11 — release claims that have been live longer than TASK_TIMEOUT_MS.
    const recovered = await this.recoverStuckClaims(tasks);
    if (recovered > 0) {
      tasks = deriveTasks(await this.log.readAll());
    }

    // 2.7.4 — pure-logic selection of the oldest claimable task.
    const candidate = selectOldestUnclaimed(tasks);
    if (!candidate) return;

    // 2.3.4 — append a claim, then re-read to resolve competing claims.
    const claim = await this.log.appendNote(`Claiming task: ${preview(candidate.content)}`, {
      subtype: 'claim',
      taskId: candidate.id,
    });

    const refreshed = deriveTasks(await this.log.readAll());
    const view = refreshed.find((t) => t.id === candidate.id);

    if (!claimStands(view, this.config.nodeId, claim._id)) {
      this.logger.log(`[agent] lost claim race for task ${candidate.id}; releasing`);
      // Courtesy release of our own losing claim. It links our claim note
      // (not the winner's), so it does not disturb the live claim.
      await this.log.appendNote('Releasing: another node claimed this task first.', {
        subtype: 'release',
        taskId: candidate.id,
      });
      return;
    }

    await this.executeClaimedTask(view);
  }

  async recoverStuckClaims(tasks) {
    const stuck = findStuckClaims(tasks, this.config.taskTimeoutMs);
    for (const task of stuck) {
      this.logger.log(
        `[agent] releasing stuck claim on task ${task.id} (held by ${task.claim.author})`
      );
      const entry = await this.log.append({
        content:
          `Releasing stale claim by ${task.claim.author}: no outcome reported within ` +
          `${this.config.taskTimeoutMs}ms. Task is available to be claimed again.`,
        tags: ['note', 'release'],
        // Link both the task and the stale claim note; linking the holder's
        // claim is what makes a third-party release authoritative.
        links: [{ target: toLink(task.id) }, { target: toLink(task.claim.claimId) }],
      });
      this.logger.log(`[agent] appended recovery release ${entry._id}`);
    }
    return stuck.length;
  }

  async executeClaimedTask(task) {
    this.logger.log(`[agent] executing task ${task.id}`);
    const deadline = Date.now() + this.config.taskTimeoutMs;

    let outcome;
    try {
      // Race the execution against the hard timeout (spec 2.7.7). The
      // executor also checks the deadline between steps so it winds down
      // promptly rather than running on after the race is lost.
      outcome = await Promise.race([
        executeTask({
          task,
          adapter: this.adapter,
          log: this.log,
          nodeId: this.config.nodeId,
          deadline,
        }),
        sleep(this.config.taskTimeoutMs).then(() => ({
          status: 'timeout',
          summary: `Execution exceeded TASK_TIMEOUT_MS (${this.config.taskTimeoutMs}ms) and was terminated.`,
          timedOut: true,
        })),
      ]);
    } catch (error) {
      outcome = { status: 'failed', summary: `Execution error: ${error.message}` };
    }

    // 2.3.6 — report the outcome.
    const subtype = outcome.status === 'complete' ?
      'completion' : (outcome.status === 'timeout' ? 'release' : 'failure');
    await this.log.appendNote(outcome.summary, { subtype, taskId: task.id });
    this.logger.log(`[agent] task ${task.id} resolved: ${subtype}`);
  }
}

function preview(content) {
  const value = String(content).replace(/\s+/g, ' ').trim();
  return value.length > 120 ? `${value.slice(0, 117)}…` : value;
}

function toLink(id) {
  // EventLog stores ObjectIds; ids in task views are hex strings.
  return id;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
