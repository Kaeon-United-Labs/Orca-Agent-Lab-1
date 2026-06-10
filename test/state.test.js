import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveTasks,
  selectOldestUnclaimed,
  claimStands,
  findStuckClaims,
} from '../src/state.js';

let counter = 0;
function entry(content, tags, { links, author = 'node-x', time = Date.now() } = {}) {
  counter += 1;
  return {
    _id: `id-${String(counter).padStart(4, '0')}`,
    content,
    properties: {
      tags,
      ...(links ? { links } : {}),
      metadata: { author, time },
    },
  };
}

test('a task with no notes is unclaimed', () => {
  const task = entry('do x', ['task']);
  const [view] = deriveTasks([task]);
  assert.equal(view.state, 'unclaimed');
  assert.equal(view.claim, null);
});

test('claim then completion by the same node', () => {
  const task = entry('do x', ['task']);
  const claim = entry('claiming', ['note', 'claim'], {
    links: [{ target: task._id }],
    author: 'node-b',
  });
  const done = entry('done', ['note', 'completion'], {
    links: [{ target: task._id }],
    author: 'node-b',
  });
  const [view] = deriveTasks([task, claim, done]);
  assert.equal(view.state, 'complete');
});

test('completion by a node that does not hold the claim is ignored', () => {
  const task = entry('do x', ['task']);
  const claim = entry('claiming', ['note', 'claim'], {
    links: [{ target: task._id }],
    author: 'node-b',
  });
  const bogus = entry('done!', ['note', 'completion'], {
    links: [{ target: task._id }],
    author: 'node-c',
  });
  const [view] = deriveTasks([task, claim, bogus]);
  assert.equal(view.state, 'claimed');
  assert.equal(view.claim.author, 'node-b');
});

test('earliest claim in the round wins; loser release does not disturb it', () => {
  const task = entry('do x', ['task']);
  const claimA = entry('claiming', ['note', 'claim'], {
    links: [{ target: task._id }],
    author: 'node-a',
  });
  const claimB = entry('claiming', ['note', 'claim'], {
    links: [{ target: task._id }],
    author: 'node-b',
  });
  const loserRelease = entry('lost race', ['note', 'release'], {
    links: [{ target: task._id }, { target: claimB._id }],
    author: 'node-b',
  });
  const [view] = deriveTasks([task, claimA, claimB, loserRelease]);
  assert.equal(view.state, 'claimed');
  assert.ok(claimStands(view, 'node-a', claimA._id));
  assert.ok(!claimStands(view, 'node-b', claimB._id));
});

test('release by the holder makes the task claimable again', () => {
  const task = entry('do x', ['task']);
  const claim = entry('claiming', ['note', 'claim'], {
    links: [{ target: task._id }],
    author: 'node-a',
  });
  const release = entry('abandoning', ['note', 'release'], {
    links: [{ target: task._id }],
    author: 'node-a',
  });
  const reclaim = entry('claiming', ['note', 'claim'], {
    links: [{ target: task._id }],
    author: 'node-b',
  });
  let [view] = deriveTasks([task, claim, release]);
  assert.equal(view.state, 'released');
  assert.ok(selectOldestUnclaimed([view]));

  [view] = deriveTasks([task, claim, release, reclaim]);
  assert.equal(view.state, 'claimed');
  assert.equal(view.claim.author, 'node-b');
});

test('third-party release is authoritative only when it links the live claim', () => {
  const task = entry('do x', ['task']);
  const claim = entry('claiming', ['note', 'claim'], {
    links: [{ target: task._id }],
    author: 'node-a',
  });
  const badRelease = entry('release', ['note', 'release'], {
    links: [{ target: task._id }],
    author: 'node-c',
  });
  let [view] = deriveTasks([task, claim, badRelease]);
  assert.equal(view.state, 'claimed');

  const recovery = entry('stale claim recovery', ['note', 'release'], {
    links: [{ target: task._id }, { target: claim._id }],
    author: 'node-c',
  });
  [view] = deriveTasks([task, claim, badRelease, recovery]);
  assert.equal(view.state, 'released');
});

test('oldest unclaimed task is selected by insertion order', () => {
  const t1 = entry('first', ['task']);
  const t2 = entry('second', ['task']);
  const claim1 = entry('claiming', ['note', 'claim'], { links: [{ target: t1._id }] });
  const views = deriveTasks([t1, t2, claim1]);
  assert.equal(selectOldestUnclaimed(views).content, 'second');
});

test('entries of unknown primary type are ignored', () => {
  const weird = entry('???', ['banana']);
  const noTags = { _id: 'id-x', content: 'no tags', properties: {} };
  assert.equal(deriveTasks([weird, noTags]).length, 0);
});

test('findStuckClaims flags only claims older than the timeout', () => {
  const now = Date.now();
  const task1 = entry('old', ['task']);
  const claim1 = entry('claiming', ['note', 'claim'], {
    links: [{ target: task1._id }],
    author: 'node-a',
    time: now - 60_000,
  });
  const task2 = entry('fresh', ['task']);
  const claim2 = entry('claiming', ['note', 'claim'], {
    links: [{ target: task2._id }],
    author: 'node-b',
    time: now - 1_000,
  });
  const views = deriveTasks([task1, claim1, task2, claim2]);
  const stuck = findStuckClaims(views, 30_000, now);
  assert.equal(stuck.length, 1);
  assert.equal(stuck[0].content, 'old');
});

test('general notes never change state and are listed on the task', () => {
  const task = entry('do x', ['task']);
  const note = entry('progress: halfway', ['note'], {
    links: [{ target: task._id }],
    author: 'node-a',
  });
  const [view] = deriveTasks([task, note]);
  assert.equal(view.state, 'unclaimed');
  assert.equal(view.notes.length, 1);
  assert.equal(view.notes[0].subtype, null);
});
