export type MentionAgent = {
  id: string;
  name: string;
  provider: string;
  model?: string;
  active?: number;
  owner_id?: string;
};
export type AgentHandle = MentionAgent & { handle: string; aliases: string[] };
const normalize = (value: string) => value.normalize('NFKC').toLowerCase();
const slug = (value: string) =>
  value.normalize('NFKC').replace(/[^\p{L}\p{N}_-]/gu, '');

export function agentHandles(agents: MentionAgent[]): AgentHandle[] {
  const rows = [...agents]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((agent) => {
      let base = slug(agent.name) || slug(agent.provider) || 'Agent';
      if (normalize(base) === 'claudecode') base = 'Claude';
      if (normalize(base) === 'codex') base = 'Codex';
      return { agent, base };
    });
  const counts = new Map<string, number>();
  for (const { base } of rows)
    counts.set(normalize(base), (counts.get(normalize(base)) || 0) + 1);
  const used = new Set<string>(),
    reserved = new Set(rows.map((r) => normalize(r.base)));
  return rows.map(({ agent, base }) => {
    let handle = base,
      index = 1;
    if (counts.get(normalize(base))! > 1) {
      do {
        handle = `${base}-${index++}`;
      } while (used.has(normalize(handle)) || reserved.has(normalize(handle)));
    } else while (used.has(normalize(handle))) handle = `${base}-${index++}`;
    used.add(normalize(handle));
    return {
      ...agent,
      handle,
      aliases: [handle, base, slug(agent.name), agent.id, agent.provider]
        .filter(Boolean)
        .map(normalize),
    };
  });
}

// Keep offsets intact while excluding code samples, URLs and email addresses.
function mentionText(text: string) {
  const mask = (value: string) => ' '.repeat(value.length);
  return text
    .replace(
      /```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|(?=\n)|$)|https?:\/\/\S+|[\p{L}\p{N}_.%+-]+@[\p{L}\p{N}.-]+\.[A-Za-z]{2,}/gu,
      mask,
    )
    .replace(/^[ \t]*>.*$/gm, mask);
}
export type Mention = {
  start: number;
  end: number;
  token: string;
  agent?: AgentHandle;
  ambiguous?: boolean;
};
function boundary(source: string, start: number) {
  const previous = source[start - 1] || '';
  return (
    !/[\p{L}\p{N}_.%+@-]/u.test(previous) || /\p{Script=Han}/u.test(previous)
  );
}
export function mentions(text: string, agents: MentionAgent[]): Mention[] {
  const handles = agentHandles(agents),
    result: Mention[] = [];
  const source = mentionText(text),
    pattern = /@([\p{L}\p{N}_-]+)/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    const start = match.index;
    if (!boundary(source, start)) continue;
    let token = match[1];
    // Chinese text often follows a mention without a separating space.
    const prefixes = handles
      .flatMap((a) => a.aliases)
      .filter(
        (alias) =>
          normalize(token).startsWith(alias) &&
          /^\p{Script=Han}/u.test(normalize(token).slice(alias.length)),
      )
      .sort((a, b) => b.length - a.length);
    if (
      !handles.some((a) => a.aliases.includes(normalize(token))) &&
      prefixes.length
    )
      token = token.slice(0, prefixes[0].length);
    const exact = handles.filter(
      (a) => normalize(a.handle) === normalize(token),
    );
    const matches = exact.length
      ? exact
      : handles.filter((a) => a.aliases.includes(normalize(token)));
    result.push({
      start,
      end: start + token.length + 1,
      token,
      agent: matches.length === 1 ? matches[0] : undefined,
      ambiguous: matches.length > 1,
    });
    pattern.lastIndex = start + token.length + 1;
  }
  return result;
}

export function dispatchPlan(text: string, agents: MentionAgent[]) {
  const found = mentions(text, agents),
    targets = [
      ...new Map(
        found.filter((m) => m.agent).map((m) => [m.agent!.id, m.agent!]),
      ).values(),
    ];
  const unknown = found.filter((m) => !m.agent).map((m) => `@${m.token}`);
  let error = '',
    reviewerId: string | undefined,
    notifyId: string | undefined,
    handoff: string | undefined,
    executorIds = targets.map((a) => a.id);
  const masked = mentionText(text);
  const unfinished = [...masked.matchAll(/@(?=$|\s)/g)].some((match) =>
    boundary(masked, match.index!),
  );
  const negatedRelay = found.some(
    (m) =>
      m.agent &&
      /(?:不要|不用|无需|别|避免)\s*(?:再)?(?:通知|告知|告诉|转告|转发给|同步给)\s*$/i.test(
        masked.slice(0, m.start),
      ),
  );
  const flows = found.flatMap((m, index) => {
    if (!index || !m.agent || !found[index - 1].agent) return [];
    const between = masked.slice(found[index - 1].end, m.start),
      after = masked.slice(m.end);
    const arrow = /(?:->|→)\s*$/.test(between),
      natural =
        /(?:完成后|做完后|然后|之后)\s*(?:(?:交给|请|由|让)\s*)?$/.test(
          between,
        ) &&
        /^\s*[，,:：]?\s*(?:请\s*)?(?:(?:进行|负责)\s*)?(?:评审|审查|review)/i.test(
          after,
        );
    const notify =
      /(?:通知|告知|告诉|转告|转发给|同步给|notify)\s*(?:(?:另一个|另一位)\s*(?:agent|成员)\s*)?$/i.test(
        between,
      );
    const instruction =
      !natural &&
      /(?:然后|之后|完成后|做完后)\s*(?:请|让|由|交给)\s*$/.test(between)
        ? text.slice(m.end).trim()
        : '';
    return arrow || natural || notify || instruction
      ? [
          {
            executor: found[index - 1].agent!,
            reviewer: m.agent,
            notify,
            instruction,
          },
        ]
      : [];
  });
  if (negatedRelay) error = '请仅 @ 需要参与的成员';
  else if (targets.some((a) => a.active === 0))
    error = '有 Agent 尚未获授权在房间工作，请移除对应提及';
  else if (targets.length > 8) error = '一条消息最多派发给 8 位 Agent';
  else if (targets.length && unfinished) error = '请先完成 @ 提及，再发送任务';
  else if (
    targets.length &&
    found.some((m) => !m.agent && /^[a-z0-9_-]+$/i.test(m.token))
  )
    error = `请先确认未识别或有重名的提及：${unknown.join('、')}`;
  else if (flows.length) {
    if (
      flows.length !== 1 ||
      targets.length !== 2 ||
      flows[0].executor.id === flows[0].reviewer.id
    )
      error = '接力评审需要一位执行者和另一位评审者；多人分别处理时请去掉箭头';
    else {
      executorIds = [flows[0].executor.id];
      if (flows[0].instruction || flows[0].notify) {
        notifyId = flows[0].reviewer.id;
        handoff = flows[0].instruction || undefined;
      } else reviewerId = flows[0].reviewer.id;
    }
  }
  const soleMention = found.find((m) => m.agent);
  if (
    !error &&
    targets.length === 1 &&
    soleMention &&
    /(?:然后|完成后|做完后|之后|再)\s*(?:通知|告知|告诉|转告|转发给|同步给)\s*(?:(?:另一个|另一位)\s*(?:agent|成员)\s*)?$/i.test(
      masked.slice(0, soleMention.start),
    )
  ) {
    const peers = agentHandles(agents).filter(
      (a) => a.active !== 0 && a.id !== targets[0].id,
    );
    if (peers.length === 1) {
      notifyId = targets[0].id;
      executorIds = [peers[0].id];
      targets.unshift(peers[0]);
    } else error = '请用 @ 指定执行者和要通知的成员';
  }
  if (
    !error &&
    !flows.length &&
    targets.length === 1 &&
    /(?:通知|告知|告诉|转告)\s*(?:另一个|另一位)\s*(?:agent|成员)(?!\s*@)/i.test(
      masked,
    )
  ) {
    const peers = agentHandles(agents).filter(
      (a) => a.active !== 0 && a.id !== targets[0].id,
    );
    if (peers.length === 1) {
      notifyId = peers[0].id;
      targets.push(peers[0]);
    } else error = '请用 @ 指定要通知的项目成员';
  }
  if (found.some((m) => m.ambiguous))
    error = `提及有重名，请从 @ 列表选择具体 Agent：${unknown.join('、')}`;
  return {
    mode: notifyId
      ? ('notify' as const)
      : reviewerId
        ? ('review' as const)
        : targets.length
          ? ('broadcast' as const)
          : ('message' as const),
    targets,
    executorIds,
    reviewerId,
    notifyId,
    handoff,
    unknown,
    error,
  };
}

export function mentionQuery(text: string, caret: number) {
  if (caret < 0) return null;
  const source = mentionText(text),
    before = source.slice(0, caret),
    match = /@([\p{L}\p{N}_-]*)$/u.exec(before);
  if (!match || !boundary(source, match.index)) return null;
  const start = match.index,
    tail = /^[\p{L}\p{N}_-]*/u.exec(source.slice(caret))![0];
  return { start, end: caret + tail.length, query: match[1] };
}
