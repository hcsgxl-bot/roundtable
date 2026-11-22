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

export function agentActivity(
  agent: { id: string; active: number; last_seen: number },
  runs: Run[],
  now = Date.now(),
) {
  if (!agent.active) return { kind: 'disabled', label: '已停用' };
  // Heartbeat describes the connector, not provider authentication or model health.
  if (!agent.last_seen || now - agent.last_seen > 60000)
    return { kind: 'offline', label: '离线' };
  if (runs.some((r) => r.agent_id === agent.id && r.state === 'running'))
    return { kind: 'working', label: '工作中' };
  if (runs.some((r) => r.agent_id === agent.id && r.state === 'queued'))
    return { kind: 'queued', label: '等待中' };
  return { kind: 'idle', label: '待命' };
}
