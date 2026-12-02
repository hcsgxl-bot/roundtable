import test from 'node:test';
import assert from 'node:assert/strict';
import {
  agentActivity,
  conversationEvents,
  latestRunProgress,
} from '../apps/web/src/activity.ts';

test('one working entry becomes the actual result, without replaying transport/tool chatter', () => {
  const runs = [{ id: 'r', agent_id: 'a', state: 'running' }];
  const result = {
    seq: 6,
    type: 'run.completed',
    run_id: 'r',
    payload: { text: '实际修改与验证结果' },
  };
  const events = [
    { seq: 1, type: 'message.dispatched' },
    { seq: 2, type: 'run.started', run_id: 'r' },
    { seq: 3, type: 'run.progress', run_id: 'r', payload: { text: '已连接' } },
    {
      seq: 4,
      type: 'run.progress',
      run_id: 'r',
      payload: { text: '正在使用 Write' },
    },
    { seq: 5, type: 'run.started', run_id: 'r' },
  ];
  assert.deepEqual(
    conversationEvents(events, runs).map((e) => e.seq),
    [1, 5],
  );
  assert.equal(
    latestRunProgress(
      events.slice(0, 4).map((e) => ({ ...e, payload: e.payload || {} })),
    ).get('r'),
    '正在使用 Write',
  );
  assert.equal(
    latestRunProgress(
      events.map((e) => ({ ...e, payload: e.payload || {} })),
    ).has('r'),
    false,
  );
  assert.deepEqual(
    conversationEvents(
      [...events, result],
      [{ ...runs[0], state: 'succeeded' }],
    ),
    [events[0], result],
  );
});

test('failures remain visible and working entries do not linger after cancellation', () => {
  const events = [
    { seq: 1, type: 'run.started', run_id: 'r' },
    { seq: 2, type: 'run.failed', run_id: 'r' },
  ];
  assert.deepEqual(
    conversationEvents(events, [{ id: 'r', agent_id: 'a', state: 'failed' }]),
    [events[1]],
  );
  assert.deepEqual(conversationEvents(events, []), [events[1]]);
});

test('connector heartbeat, room grant and run state determine sidebar status', () => {
  const now = 100000,
    a = { id: 'a', active: 1, last_seen: now },
    working = { id: 'r', agent_id: 'a', state: 'running' };
  assert.equal(agentActivity(a, [], now).label, 'Idle');
  assert.equal(agentActivity(a, [working], now).label, 'Working');
  assert.equal(
    agentActivity(a, [{ ...working, state: 'queued' }], now).label,
    'Queued',
  );
  assert.equal(
    agentActivity({ ...a, last_seen: now - 60001 }, [working], now).label,
    'Offline',
  );
  assert.equal(
    agentActivity({ ...a, active: 0 }, [working], now).label,
    'Disabled',
  );
  assert.equal(
    agentActivity(a, [{ ...working, agent_id: 'other' }], now).label,
    'Idle',
  );
  assert.equal(agentActivity(a, [], now, 'zh').label, '待命');
  assert.equal(agentActivity(a, [working], now, 'zh').label, '工作中');
  assert.equal(
    agentActivity(a, [{ ...working, state: 'queued' }], now, 'zh').label,
    '等待中',
  );
  assert.equal(
    agentActivity({ ...a, last_seen: now - 60001 }, [working], now, 'zh').label,
    '离线',
  );
  assert.equal(
    agentActivity({ ...a, active: 0 }, [working], now, 'zh').label,
    '已停用',
  );
});
