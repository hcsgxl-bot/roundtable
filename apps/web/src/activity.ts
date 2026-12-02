import type { Locale } from './i18n.ts';

type Run = { id: string; agent_id: string; state: string };
type Event = { type: string; run_id?: string; seq: number };

// Historical transport/tool events remain in the audit log, not the chat.
export function conversationEvents<T extends Event>(events: T[], runs: Run[]) {
  const active = new Set(
    runs.filter((r) => r.state === 'running').map((r) => r.id),
  );
  const starts = new Map<string, number>();
  for (const e of events)
    if (e.type === 'run.started' && active.has(e.run_id))
      starts.set(e.run_id, e.seq);
  return events.filter((e) => {
    if (
      [
        'task.updated',
        'agent.grant',
        'member.joined',
        'run.progress',
        'room.created',
        'room.updated',
      ].includes(e.type)
    )
      return false;
    return e.type !== 'run.started' || starts.get(e.run_id) === e.seq;
  });
}

export function latestRunProgress(
  events: (Event & { payload: { text?: string } })[],
) {
  const latest = new Map<string, string>();
  for (const event of events) {
    if (!event.run_id) continue;
    if (event.type === 'run.started') latest.delete(event.run_id);
    if (event.type === 'run.progress' && event.payload.text?.trim())
      latest.set(event.run_id, event.payload.text.trim());
  }
  return latest;
}

const activityText: Record<
  Locale,
  Record<'disabled' | 'offline' | 'working' | 'queued' | 'idle', string>
> = {
  en: {
    disabled: 'Disabled',
    offline: 'Offline',
    working: 'Working',
    queued: 'Queued',
    idle: 'Idle',
  },
  zh: {
    disabled: '已停用',
    offline: '离线',
    working: '工作中',
    queued: '等待中',
    idle: '待命',
  },
};

export function agentActivity(
  agent: { id: string; active: number; last_seen: number },
  runs: Run[],
  now = Date.now(),
  locale: Locale = 'en',
) {
  const labels = activityText[locale];
  if (!agent.active) return { kind: 'disabled', label: labels.disabled };
  // Heartbeat describes the connector, not provider authentication or model health.
  if (!agent.last_seen || now - agent.last_seen > 60000)
    return { kind: 'offline', label: labels.offline };
  if (runs.some((r) => r.agent_id === agent.id && r.state === 'running'))
    return { kind: 'working', label: labels.working };
  if (runs.some((r) => r.agent_id === agent.id && r.state === 'queued'))
    return { kind: 'queued', label: labels.queued };
  return { kind: 'idle', label: labels.idle };
}
