import React, { useState, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { requestId, copyText } from './browser.ts';
import qrcode from 'qrcode-generator';
import { Composer, MentionText } from './Composer.tsx';
import { agentHandles } from '../../../packages/contracts/mentions.ts';
import { agentActivity, conversationEvents } from './activity.ts';

function qrImage(url: string) {
  const code = qrcode(0, 'M');
  code.addData(url);
  code.make();
  return code.createDataURL(5, 20);
}

const stateLabels: Record<string, string> = {
  queued: '等待执行',
  implementing: '正在执行',
  reviewing: '独立评审',
  awaiting_acceptance: '等待你确认',
  done: '已交付',
  needs_human: '需要你处理',
  cancelled: '已停止',
};
const nameOf = (s: any, id: string) =>
  id === 'system'
    ? '工作室'
    : s.agents.find((a: any) => a.id === id)?.name ||
      s.members.find((m: any) => m.id === id)?.name ||
      '成员';
async function api(path: string, options: any = {}) {
  const response = await fetch('/api' + path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || '请求失败');
  return body;
}
const post = (path: string, body: any) =>
  api(path, { method: 'POST', body: JSON.stringify(body) });
function App() {
  const [snapshot, setSnapshot] = useState<any>(null),
    [error, setError] = useState(''),
    [loadError, setLoadError] = useState(''),
    [login, setLogin] = useState(false),
    [inviteInput, setInviteInput] = useState('');
  const [draftSeed, setDraftSeed] = useState<{
    text: string;
    id: string;
  } | null>(null);
  const [selected, setSelected] = useState(''),
    [modal, setModal] = useState<any>(null),
    [inviteName, setInviteName] = useState(''),
    [mobilePanel, setMobilePanel] = useState(false);
  const bottom = useRef<HTMLDivElement>(null),
    refreshTimer = useRef<any>(null);
  async function load() {
    try {
      const data = await api('/rooms/general');
      setSnapshot(data);
      setLoadError('');
      setLogin(false);
      if (data.tasks.length)
        setSelected((previous) => previous || data.tasks[0].id);
    } catch (e) {
      setLoadError(
        (e as Error).message === 'Failed to fetch'
          ? '暂时无法连接工作室，正在重试…'
          : (e as Error).message,
      );
    }
  }
  useEffect(() => {
    (async () => {
      const invitation = new URLSearchParams(location.search).get('invite');
      try {
        if (invitation) {
          await post('/session/redeem', { token: invitation });
          history.replaceState({}, '', location.pathname);
        } else {
          try {
            await api('/rooms');
          } catch {
            await post('/session/local', {});
          }
        }
        await load();
      } catch {
        setLogin(true);
      }
    })();
  }, []);
  useEffect(() => {
    if (!snapshot) return;
    const stream = new EventSource(
      '/api/rooms/general/stream?after=' + (snapshot.events.at(-1)?.seq || 0),
    );
    stream.onmessage = () => {
      if (!refreshTimer.current)
        refreshTimer.current = setTimeout(() => {
          refreshTimer.current = null;
          load();
        }, 200);
    };
    const timer = setInterval(load, 15000);
    return () => {
      stream.close();
      clearInterval(timer);
      clearTimeout(refreshTimer.current);
      refreshTimer.current = null;
    };
  }, [!!snapshot]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [snapshot?.events.at(-1)?.seq]);
  async function send(text: string, key: string) {
    setError('');
    const result = await post('/rooms/general/dispatches', {
      text,
      project_key: 'sandbox',
      key,
    });
    if (result.task_ids[0]) setSelected(result.task_ids[0]);
    await load();
  }
  async function action(task: any, kind: string) {
    if (
      kind === 'retry' &&
      !confirm('请先核对上一次执行是否已产生文件修改。确认要新建一次执行吗？')
    )
      return;
    try {
      await post(`/tasks/${task.id}/actions`, {
        action: kind,
        ...(kind === 'retry' ? { confirmed: true } : {}),
      });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function showArtifact(id: string) {
    try {
      const a = await api(`/artifacts/${id}`);
      let content = a.content;
      try {
        const data = JSON.parse(content);
        content =
          data.summary +
          (data.warnings?.length
            ? '\n\n快照说明：\n' + data.warnings.join('\n')
            : '') +
          (data.patch ? '\n\n' + data.patch : '') +
          (data.files?.length
            ? '\n\n' +
              data.files
                .map((f: any) => `── ${f.path} ──\n${f.content}`)
                .join('\n\n')
            : '');
      } catch {}
      setModal({
        type: 'artifact',
        title: '交付物快照',
        content,
        sha: a.sha256,
      });
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function connectAgent() {
    try {
      const c = await post('/connectors', {
        name: inviteName.trim() || '我的机器',
      });
      const config = {
        url: snapshot.share_origin || location.origin,
        token: c.token,
        room: 'general',
        profiles: [
          {
            id: 'claude-' + requestId(),
            name: inviteName.trim() || '我的 Claude',
            provider: 'claude',
            model: 'glm-5.3',
            platform: 'native',
            binary: 'claude',
          },
        ],
        projects: { sandbox: '/absolute/path/to/project' },
      };
      setModal({
        type: 'connector',
        title: '接入我的 Agent',
        content: JSON.stringify(config, null, 2),
      });
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function pairPhone() {
    try {
      const { token } = await post('/session/pair', {});
      setModal({ type: 'pair', title: '手机扫码连接', token });
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function copy(value: string) {
    try {
      await copyText(value);
    } catch (e) {
      setModal((previous) => ({ ...previous, copyHint: (e as Error).message }));
    }
  }
  if (login)
    return (
      <div className="login">
        <div className="brand-mark">共</div>
        <h1>加入你的工作室</h1>
        <p>用邀请连接到同一个房间，和团队的 Agent 一起工作。</p>
        <input
          aria-label="邀请凭据"
          value={inviteInput}
          onChange={(e) => setInviteInput(e.target.value)}
          placeholder="粘贴邀请凭据"
        />
        <button
          className="primary"
          onClick={async () => {
            try {
              await post('/session/redeem', { token: inviteInput });
              setLogin(false);
              await load();
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          加入工作室
        </button>
        {error && <p role="alert">{error}</p>}
      </div>
    );
  if (!snapshot)
    return (
      <div className="loading">
        <div className="brand-mark">共</div>正在打开工作室…
      </div>
    );
  const s = snapshot,
    task = s.tasks.find((t: any) => t.id === selected) || s.tasks[0],
    working = s.tasks.filter((t: any) =>
      ['queued', 'implementing', 'reviewing'].includes(t.state),
    ).length;
  const inviteLink =
    (s.share_origin || location.origin) + '/?invite=' + (modal?.token || '');
  const events = conversationEvents<any>(s.events, s.runs);
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">共</div>
          <div>
            <strong>共作</strong>
            <span>AGENT WORKSPACE</span>
          </div>
        </div>
        <div className="workspace-label">
          工作空间 <span>01</span>
        </div>
        <button className="room-active">
          <span className="hash">#</span>
          <span>项目工作室</span>
          <span className="room-dot" />
        </button>
        <div className="sidebar-section">
          <span>房间成员</span>
          <span>{s.members.length + s.agents.length}</span>
        </div>
        {s.members.map((m: any) => (
          <div className="member" key={m.id}>
            <span className="avatar human">{m.name[0]}</span>
            <span>
              {m.name}
              {m.id === s.me.id && <small>你</small>}
            </span>
            <span className="dot" />
          </div>
        ))}
        {s.agents.map((a: any) => (
          <div className="member" key={a.id}>
            <span className={'avatar ' + a.provider}>
              {a.provider === 'claude' ? '✳' : '⌘'}
            </span>
            <div>
              <span>{a.name}</span>
              <small>{a.model || '原生 CLI'}</small>
            </div>
          </div>
        ))}
        <div className="sidebar-note">
          <span>↗</span>
          <div>
            各自运行，共同推进<p>执行、评审与交付，都留在这个房间。</p>
          </div>
        </div>
        <button
          className="invite-button"
          onClick={() => {
            setInviteName('');
            setModal({ type: 'invite', title: '邀请一位协作者' });
          }}
        >
          ＋ 邀请成员
        </button>
        <button
          className="invite-button"
          onClick={() => {
            setInviteName('');
            setModal({ type: 'connector', title: '接入我的 Agent' });
          }}
        >
          ＋ 接入我的 Agent
        </button>
        <div className="profile">
          <span className="avatar human">{s.me.name[0]}</span>
          <div>
            {s.me.name}
            <small>个人工作室</small>
          </div>
          <span>⌄</span>
        </div>
      </aside>
      <main className="chat">
        <header className="chat-header">
          <div>
            <h1>
              <span>#</span> 项目工作室
            </h1>
            <p>与 Agent 讨论，把工作一步步交付</p>
          </div>
          <button
            className="secondary phone-toggle"
            onClick={pairPhone}
            disabled={!s.share_origin}
            title={
              s.share_origin ? '手机扫码连接' : '手机接入等待配置局域网地址'
            }
          >
            连接手机
          </button>
          <button
            className="task-toggle"
            onClick={() => setMobilePanel(!mobilePanel)}
          >
            任务 <span>{s.tasks.length}</span>
          </button>
          <div className="header-status">
            <i className="dot" />
            {working ? `${working} 项工作进行中` : '准备就绪'}
          </div>
        </header>
        <div className="conversation">
          <div className="day-divider">
            <span>最近 300 条记录 · 所有进度保存在工作室</span>
          </div>
          {!events.length ? (
            <div className="empty">
              <div className="empty-symbol">✳</div>
              <span className="eyebrow">ONE ROOM. SHARED PROGRESS.</span>
              <h2>把下一件事，交给团队。</h2>
              <p>
                选择一位 Agent 开始。需要第二双眼睛时，
                <br />
                让另一位 Agent 独立评审。
              </p>
              <div className="suggestions">
                {[
                  '请介绍你的模型与能力，不使用工具。',
                  '创建一个简单的工具函数，并给出测试建议。',
                  '检查当前项目，列出下一步计划。',
                ].map((p, i) => (
                  <button
                    key={p}
                    onClick={() => {
                      const handles = agentHandles(s.agents).filter(
                          (a) => a.active !== 0,
                        ),
                        a =
                          handles.find(
                            (a) =>
                              a.provider === (i === 1 ? 'codex' : 'claude'),
                          ) || handles[0];
                      setDraftSeed({
                        text: (a ? '@' + a.handle + ' ' : '') + p,
                        id: requestId(),
                      });
                    }}
                  >
                    <span>{['↗', '⌘', '☷'][i]}</span>
                    {p}
                    <b>↗</b>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            events.map((e: any) => {
              const a = s.agents.find((a: any) => a.id === e.actor_id),
                isSystem = e.actor_id === 'system',
                isProgress = e.type === 'run.started';
              if (isSystem)
                return (
                  <div className="system-event" key={e.seq}>
                    <span>◇</span>
                    {e.payload.text || '任务状态已更新'}
                  </div>
                );
              const review = e.payload.review;
              const content = review
                ? review.verdict === 'pass'
                  ? '评审通过，等待人工确认。'
                  : review.findings?.join('\n') || '评审需要人工核对。'
                : isProgress
                  ? '已接到任务 · 工作中…'
                  : e.payload.text || '';
              return (
                <article
                  className={'message ' + (isProgress ? 'progress' : '')}
                  key={e.seq}
                >
                  <span className={'avatar ' + (a?.provider || 'human')}>
                    {a
                      ? a.provider === 'claude'
                        ? '✳'
                        : '⌘'
                      : nameOf(s, e.actor_id)[0]}
                  </span>
                  <div className="message-body">
                    <div className="message-heading">
                      <strong>{nameOf(s, e.actor_id)}</strong>
                      {a && <span className="agent-badge">AGENT</span>}
                      <time>
                        {new Date(e.created_at).toLocaleTimeString('zh-CN', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </time>
                      {e.payload.model && (
                        <span className="model-label">{e.payload.model}</span>
                      )}
                    </div>
                    {e.type === 'message.dispatched' && (
                      <div className="dispatch-label">
                        {e.payload.agent_ids
                          .map((id: string) => nameOf(s, id))
                          .join('、')}
                        {e.payload.reviewer_id
                          ? ` 执行 → ${nameOf(s, e.payload.reviewer_id)} 独立评审`
                          : ' · 分别处理'}
                      </div>
                    )}
                    {e.type === 'task.created' && (
                      <div className="dispatch-label">
                        交给 {nameOf(s, e.payload.agent_id)}
                        {e.payload.reviewer_id &&
                          ` · ${nameOf(s, e.payload.reviewer_id)} 独立评审`}
                      </div>
                    )}
                    <div
                      className={
                        'message-content ' +
                        (e.type === 'run.failed' ? 'failure' : '')
                      }
                    >
                      <MentionText text={content} agents={s.agents} />
                    </div>
                    {e.payload.artifact_id && (
                      <button
                        className="artifact-card"
                        onClick={() => showArtifact(e.payload.artifact_id)}
                      >
                        <span>▤</span>
                        <div>
                          <strong>查看交付物</strong>
                        </div>
                        <b>↗</b>
                      </button>
                    )}
                    {e.task_id && !isProgress && (
                      <button
                        className="thread-link"
                        onClick={() => {
                          setSelected(e.task_id);
                          setMobilePanel(true);
                        }}
                      >
                        查看关联任务 →
                      </button>
                    )}
                    {e.payload.task_ids?.map((id: string, index: number) => (
                      <button
                        className="thread-link"
                        key={id}
                        onClick={() => {
                          setSelected(id);
                          setMobilePanel(true);
                        }}
                      >
                        {nameOf(s, e.payload.agent_ids[index])} 的任务 →
                      </button>
                    ))}
                  </div>
                </article>
              );
            })
          )}
          <div ref={bottom} />
        </div>
        <footer className="composer-area">
          {(error || loadError) && (
            <div className="error-banner" role="alert">
              {error || loadError}
              <button
                onClick={() => {
                  setError('');
                  setLoadError('');
                }}
              >
                ×
              </button>
            </div>
          )}
          <Composer
            agents={s.agents}
            members={s.members}
            draftKey={`chatroom-draft:${s.me.id}:general`}
            seed={draftSeed}
            onSend={send}
            onError={setError}
          />
        </footer>
      </main>
      <aside className={'inspector ' + (mobilePanel ? 'visible' : '')}>
        <div className="inspector-header">
          <h2>工作进展</h2>
          <span>{s.tasks.length}</span>
          <button onClick={() => setMobilePanel(false)}>×</button>
        </div>
        <section className="agent-monitor" aria-label="Agent 状态">
          {s.agents.map((a: any) => {
            const activity = agentActivity(a, s.runs);
            return (
              <div className="agent-activity" key={a.id}>
                <span className={'avatar ' + a.provider}>
                  {a.provider === 'claude' ? '✳' : '⌘'}
                </span>
                <div>
                  <strong>{a.name}</strong>
                  <small>{a.model || '原生 CLI'}</small>
                </div>
                <span
                  className={'activity-state ' + activity.kind}
                  title={
                    activity.kind === 'offline'
                      ? '执行端心跳已中断'
                      : activity.kind === 'disabled'
                        ? '房间调用已停用'
                        : '执行端在线'
                  }
                >
                  <i />
                  {activity.label}
                </span>
              </div>
            );
          })}
        </section>
        <div className="task-list">
          {!s.tasks.length ? (
            <div className="no-tasks">
              <span>☷</span>
              <strong>为每件工作留下脉络</strong>
              <p>派发任务后，在这里查看执行、评审与交付。</p>
            </div>
          ) : (
            s.tasks.map((t: any) => (
              <button
                className={'task-item ' + (task?.id === t.id ? 'selected' : '')}
                key={t.id}
                onClick={() => setSelected(t.id)}
              >
                <span className={'task-state ' + t.state}>
                  {stateLabels[t.state]}
                </span>
                <strong>{t.prompt}</strong>
                <small>
                  {nameOf(s, t.agent_id)}
                  {t.reviewer_id ? ` → ${nameOf(s, t.reviewer_id)}` : ''}
                </small>
              </button>
            ))
          )}
        </div>
        {task && (
          <div className="task-details">
            <span className="eyebrow">当前任务</span>
            <h3>{task.prompt}</h3>
            <div className="steps">
              {[
                ['execute', '执行'],
                ['review', task.reviewer_id ? '评审' : '未设评审'],
                ['accept', '交付'],
              ].map(([phase, label], i) => {
                const completed =
                  phase === 'execute'
                    ? s.runs.some(
                        (r: any) =>
                          r.task_id === task.id &&
                          r.phase === 'execute' &&
                          r.state === 'succeeded',
                      )
                    : phase === 'review'
                      ? !!task.reviewer_id &&
                        ['awaiting_acceptance', 'done'].includes(task.state)
                      : task.state === 'done';
                return (
                  <div
                    className={'step ' + (completed ? 'completed' : '')}
                    key={phase}
                  >
                    <i>
                      {phase === 'review' && !task.reviewer_id
                        ? '—'
                        : completed
                          ? '✓'
                          : i + 1}
                    </i>
                    <span>{label}</span>
                  </div>
                );
              })}
            </div>
            <p className="round">
              返工 {task.round} / {task.max_rounds} 轮
            </p>
            {task.artifact_id && (
              <button
                className="secondary full"
                onClick={() => showArtifact(task.artifact_id)}
              >
                查看最新交付物 ↗
              </button>
            )}
            {task.state === 'awaiting_acceptance' && (
              <button
                className="primary full"
                onClick={() => action(task, 'accept')}
              >
                确认交付 ✓
              </button>
            )}
            {task.state === 'needs_human' && (
              <button
                className="secondary full"
                onClick={() => action(task, 'retry')}
              >
                核对后重试
              </button>
            )}
            {!['done', 'cancelled'].includes(task.state) && (
              <button
                className="stop full"
                onClick={() => action(task, 'stop')}
              >
                停止任务
              </button>
            )}
          </div>
        )}
      </aside>
      {modal && (
        <div className="modal-overlay" onClick={() => setModal(null)}>
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label={modal.title}
            onClick={(e) => e.stopPropagation()}
          >
            <header>
              <h2>{modal.title}</h2>
              <button aria-label="关闭对话框" onClick={() => setModal(null)}>
                ×
              </button>
            </header>
            {modal.type === 'artifact' ? (
              <>
                <p className="hash-label">SHA-256 · {modal.sha}</p>
                <pre>{modal.content}</pre>
              </>
            ) : modal.type === 'connector' ? (
              <>
                <p>
                  Agent 在你自己的机器运行。接入后，本房间成员可以派发 sandbox
                  项目任务；模型订阅凭据不会上传。
                </p>
                {modal.content ? (
                  <>
                    <p>
                      将配置保存到本机
                      .local/remote-connector.json，修改项目绝对路径和 CLI
                      配置，再运行 npm run connector。凭据有效期 30
                      天，请仅在本人机器保存。
                    </p>
                    <pre>{modal.content}</pre>
                    <button
                      className="primary full"
                      onClick={() => copy(modal.content)}
                    >
                      复制连接器配置
                    </button>
                  </>
                ) : (
                  <>
                    <input
                      aria-label="Agent 名字"
                      placeholder="我的 Claude"
                      value={inviteName}
                      onChange={(e) => setInviteName(e.target.value)}
                    />
                    <button className="primary full" onClick={connectAgent}>
                      创建我的连接器凭据
                    </button>
                  </>
                )}
                <p>我在此房间的 Agent 授权</p>
                {s.agents
                  .filter((a: any) => a.owner_id === s.me.id)
                  .map((a: any) => (
                    <button
                      className="secondary full"
                      key={a.id}
                      onClick={async () => {
                        try {
                          await post(`/rooms/general/agents/${a.id}`, {
                            active: !a.active,
                          });
                          await load();
                        } catch (e) {
                          setError((e as Error).message);
                        }
                      }}
                    >
                      {a.name} ·{' '}
                      {a.active ? '撤销房间调用权限' : '允许房间调用'}
                    </button>
                  ))}
              </>
            ) : (
              <>
                <p>
                  {modal.type === 'pair'
                    ? '手机与电脑连接同一路由器，用相机扫码后在浏览器打开。链接十分钟内有效，仅可使用一次；登录后使用你当前的身份，查看和推进同一房间。'
                    : '邀请链接一小时内有效，仅可使用一次。协作者加入后可以查看并推进房间里已授权的工作。'}
                </p>
                {modal.token ? (
                  <>
                    <img
                      className="invite-qr"
                      src={qrImage(inviteLink)}
                      alt="手机扫描加入房间"
                    />
                    <label>邀请链接</label>
                    <input readOnly aria-label="加入链接" value={inviteLink} />
                    <button
                      className="primary full"
                      onClick={() => copy(inviteLink)}
                    >
                      复制邀请链接
                    </button>
                  </>
                ) : (
                  <>
                    <input
                      autoFocus
                      placeholder="协作者的名字"
                      aria-label="协作者名字"
                      value={inviteName}
                      onChange={(e) => setInviteName(e.target.value)}
                    />
                    <button
                      disabled={!inviteName.trim()}
                      className="primary full"
                      onClick={async () => {
                        try {
                          const result = await post('/rooms/general/invites', {
                            name: inviteName.trim(),
                          });
                          setModal({ ...modal, token: result.token });
                          await load();
                        } catch (e) {
                          setError((e as Error).message);
                        }
                      }}
                    >
                      创建邀请
                    </button>
                  </>
                )}
              </>
            )}
            {modal.copyHint && <p role="status">{modal.copyHint}</p>}
          </section>
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
