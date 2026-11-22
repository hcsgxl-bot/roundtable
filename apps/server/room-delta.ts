import type { Store } from './store.ts';

export function roomDelta(
  store: Store,
  room: string,
  agent: string,
  task: string,
  after: number,
  before: number,
) {
  const rows = store.all(
    `SELECT e.seq, e.created_at, e.type, coalesce(a.name,u.name,'工作室') actor,
      substr(json_extract(e.payload,'$.text'),1,1201) text,
      coalesce(json_extract(e.payload,'$.artifact_id'),json_extract(e.payload,'$.review.artifact_id')) artifact_id,
      json_extract(e.payload,'$.review.verdict') verdict, json_extract(e.payload,'$.superseded') superseded,
      count(*) OVER () total
     FROM events e LEFT JOIN agents a ON a.id=e.actor_id LEFT JOIN users u ON u.id=e.actor_id
     WHERE e.room_id=? AND e.seq>? AND e.seq<=?
       AND e.type IN ('message.posted','message.dispatched','task.created','task.supplemented','run.completed')
       AND NOT (e.type='run.completed' AND e.actor_id=? AND ?>0)
       AND NOT (e.type IN ('task.created','task.supplemented') AND e.task_id IS ?)
       AND NOT EXISTS (SELECT 1 FROM json_each(e.payload,'$.task_ids') WHERE value=?)
     ORDER BY e.seq DESC LIMIT 15`,
    room,
    after,
    before,
    agent,
    after,
    task,
    task,
  );
  const entries = [];
  let available = 11800;
  for (const { total, ...row } of rows) {
    const source = row.text || '';
    row.text =
      source.length > 1200 ? source.slice(0, 1200) + ' [truncated]' : source;
    const size = JSON.stringify(row).replaceAll('<', '\\u003c').length + 1;
    if (size > available) break;
    available -= size;
    entries.unshift(row);
  }
  const omitted = (rows[0]?.total || 0) - entries.length;
  if (omitted)
    entries.unshift({
      actor: '工作室',
      text: `已折叠更早的 ${omitted} 条公共记录`,
    });
  return entries;
}
