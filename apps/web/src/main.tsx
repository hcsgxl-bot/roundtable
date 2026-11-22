import React, { useState, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { requestId, copyText } from './browser.ts';
import qrcode from 'qrcode-generator';
import type { FileInput } from '../../../packages/contracts/index.ts';
import { Composer, MentionText } from './Composer.tsx';
import {
  agentActivity,
  conversationEvents,
  latestRunProgress,
} from './activity.ts';
import { AgentMessage, CopyTextButton } from './AgentMessage.tsx';
import { RunProgress } from './RunProgress.tsx';
import { Projects } from './Projects.tsx';
import { Dialog, Icon, ProjectMenu } from './ui.tsx';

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
  done: '已完成',
  needs_human: '需要你处理',
  cancelled: '已停止',
};
const nameOf = (s: any, id: string) =>
  id === 'system'
    ? '工作室'
    : s.agents.find((a: any) => a.id === id)?.name ||
      s.members.find((m: any) => m.id === id)?.name ||
      '成员';
class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
async function api(path: string, options: any = {}) {
  const response = await fetch('/api' + path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  }).catch(() => {
    throw new ApiError('暂时无法连接工作室', 0);
  });
  const body = await response.json().catch(() => {
    throw new ApiError('工作室响应异常', response.status);
  });
  if (!response.ok)
    throw new ApiError(body.error || '请求失败', response.status);
  return body;
}
const post = (path: string, body: any) =>
  api(path, { method: 'POST', body: JSON.stringify(body) });
function App() {
  const [rooms, setRooms] = useState<any[]>([]),
    [switching, setSwitching] = useState(false),
    [navigation, setNavigation] = useState(false),
    [details, setDetails] = useState(true);
  const roomRef = useRef(''),
    loadedRoomRef = useRef(''),
    loadGeneration = useRef(0);
  const [narrow, setNarrow] = useState(
    () => matchMedia('(max-width:1150px)').matches,
  );
  useEffect(() => {
    const media = matchMedia('(max-width:1150px)'),
      change = () => setNarrow(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('chatroom-theme') || 'system';
    } catch {
      return 'system';
    }
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('chatroom-theme', theme);
    } catch {}
  }, [theme]);
  const [snapshot, setSnapshot] = useState<any>(null),
    [error, setError] = useState(''),
    [loadError, setLoadError] = useState(''),
    [streamInterrupted, setStreamInterrupted] = useState(false),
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
  const events = snapshot
    ? conversationEvents<any>(snapshot.events, snapshot.runs)
    : [];
  async function load(preferred?: string) {
    const generation = ++loadGeneration.current;
    try {
      const list = await api('/rooms');
      if (generation !== loadGeneration.current) return;
      let saved = '';
      try {
        saved = localStorage.getItem('chatroom-project') || '';
      } catch {}
      const desired =
        preferred ||
        roomRef.current ||
        new URLSearchParams(location.search).get('project') ||
        saved;
      const room =
        list.find((r: any) => r.id === desired) ||
        list.find((r: any) => !r.archived) ||
        list[0];
      if (!room) throw new Error('没有可访问的项目');
      const data = await api('/rooms/' + encodeURIComponent(room.id));
      if (generation !== loadGeneration.current) return;
      roomRef.current = room.id;
      loadedRoomRef.current = room.id;
      setRooms(list);
      setSnapshot(data);
      try {
        localStorage.setItem('chatroom-project', room.id);
      } catch {}
      const url = new URL(location.href);
      url.searchParams.set('project', room.id);
      history.replaceState({}, '', url);
      setLoadError('');
      setLogin(false);
      setSelected((previous) =>
        data.tasks.some((t: any) => t.id === previous)
          ? previous
          : data.tasks[0]?.id || '',
      );
    } catch (e) {
      if (generation !== loadGeneration.current) return;
      roomRef.current = loadedRoomRef.current;
      setLoadError(
        e instanceof ApiError && e.status === 0 && loadedRoomRef.current
          ? '暂时无法连接工作室，正在重试…'
          : (e as Error).message,
      );
    } finally {
      if (generation === loadGeneration.current) setSwitching(false);
    }
  }
  async function chooseProject(id: string) {
    setNavigation(false);
    if (id === roomRef.current) return;
    roomRef.current = id;
    setSwitching(true);
    setDraftSeed(null);
    setError('');
    setNavigation(false);
    setMobilePanel(false);
    await load(id);
  }
  async function connect() {
    const invitation = new URLSearchParams(location.search).get('invite');
    try {
      if (invitation) {
        await post('/session/redeem', { token: invitation });
        const url = new URL(location.href);
        url.searchParams.delete('invite');
        history.replaceState({}, '', url);
      } else {
        try {
          await api('/rooms');
        } catch (e) {
          if (!(e instanceof ApiError) || e.status !== 401) throw e;
          await post('/session/local', {});
        }
      }
      await load();
    } catch (e) {
      if (
        e instanceof ApiError &&
        [400, 401, 403, 404, 410].includes(e.status)
      ) {
        if (invitation) setError(e.message);
        setLogin(true);
      } else {
        setLoadError((e as Error).message);
      }
    }
  }
  useEffect(() => {
    connect();
  }, []);
  useEffect(() => {
    if (!snapshot) return;
    const stream = new EventSource(
      '/api/rooms/' +
        encodeURIComponent(snapshot.room.id) +
        '/stream?after=' +
        (snapshot.events.at(-1)?.seq || 0),
    );
    let interrupted = false;
    setStreamInterrupted(false);
    stream.onerror = () => {
      interrupted = true;
      setStreamInterrupted(true);
    };
    stream.onopen = () => {
      if (!interrupted) return;
      interrupted = false;
      setStreamInterrupted(false);
      load();
    };
    stream.onmessage = () => {
      if (!refreshTimer.current)
        refreshTimer.current = setTimeout(() => {
          refreshTimer.current = null;
          load();
        }, 200);
    };
    const timer = setInterval(() => load(), 15000);
    return () => {
      stream.close();
      clearInterval(timer);
      clearTimeout(refreshTimer.current);
      refreshTimer.current = null;
    };
  }, [snapshot?.room.id]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [snapshot?.room.id, events.at(-1)?.seq]);
  useEffect(() => {
    if (snapshot) document.title = snapshot.room.name + ' · 共作';
  }, [snapshot?.room.id, snapshot?.room.name]);
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNavigation(false);
        setMobilePanel(false);
      }
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, []);
  useEffect(() => {
    if (narrow && navigation)
      document
        .querySelector<HTMLButtonElement>('.sidebar .projects-heading button')
        ?.focus();
    else if (narrow && mobilePanel)
      document
        .querySelector<HTMLButtonElement>('.inspector-header button')
        ?.focus();
  }, [navigation, mobilePanel, narrow]);
  async function send(text: string, key: string, attachments: FileInput[]) {
    setError('');
    const room = snapshot.room.id;
    const result = await post(
      '/rooms/' + encodeURIComponent(room) + '/dispatches',
      {
        text,
        key,
        attachments,
      },
    );
    if (roomRef.current !== room) return;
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
  async function saveSupplement(event: React.FormEvent) {
    event.preventDefault();
    if (modal.busy || !modal.text.trim()) return;
    const pending = modal;
    setModal({ ...pending, busy: true, error: '' });
    try {
      await post(`/tasks/${encodeURIComponent(pending.taskId)}/supplements`, {
        text: pending.text.trim(),
        key: pending.key,
      });
      setModal(null);
      await load();
    } catch (e) {
      setModal({ ...pending, busy: false, error: (e as Error).message });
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
        room: snapshot.room.id,
        profiles: [
          {
            id: 'claude-' + requestId(),
            name: inviteName.trim() || '我的 Claude',
            provider: 'claude',
            model: '',
            platform: 'native',
            binary: 'claude',
          },
        ],
        projects: { [snapshot.room.project_key]: '/absolute/path/to/project' },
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
  function newProject() {
    setModal({
      type: 'project',
      title: '新建项目',
      name: '',
      key: requestId(),
      agents: snapshot.owned_agents
        .filter((a: any) =>
          snapshot.agents.some((b: any) => b.id === a.id && b.active),
        )
        .map((a: any) => a.id),
    });
    setNavigation(false);
  }
  async function projectAction(kind: string) {
    const room = snapshot.room;
    if (kind === 'rename')
      setModal({
        type: 'project',
        title: '重命名项目',
        room: room.id,
        name: room.name,
      });
    if (kind === 'invite') {
      setInviteName('');
      setModal({ type: 'invite', title: '邀请成员' });
    }
    if (kind === 'agents') {
      setInviteName('');
      setModal({ type: 'connector', title: '管理 Agent' });
    }
    try {
      if (kind === 'folder') {
        const { path } = await api('/rooms/' + room.id + '/folder');
        setModal({ type: 'folder', title: '项目目录', room: room.id, path });
      }
      if (kind === 'pin')
        await post(`/rooms/${room.id}/preferences`, {
          pinned: !rooms.find((r) => r.id === room.id)?.pinned,
        });
      if (kind === 'archive')
        await api(`/rooms/${room.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ archived: !room.archived }),
        });
      if (['pin', 'archive'].includes(kind)) await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function saveProject(e: React.FormEvent) {
    e.preventDefault();
    const editing = modal;
    setModal({ ...editing, busy: true, error: '' });
    try {
      const room = editing.room
        ? await api(`/rooms/${editing.room}`, {
            method: 'PATCH',
            body: JSON.stringify({ name: editing.name }),
          })
        : await post('/rooms', {
            name: editing.name,
            agent_ids: editing.agents,
            ...(editing.folder?.trim() && { folder: editing.folder.trim() }),
            key: editing.key,
          });
      setModal(null);
      setNavigation(false);
      setDraftSeed(null);
      setSwitching(true);
      roomRef.current = room.id;
      await load(room.id);
    } catch (e) {
      setModal({ ...editing, busy: false, error: (e as Error).message });
    }
  }
  if (login)
    return (
      <div className="login">
        <div className="brand-mark">共</div>
        <h1>加入项目</h1>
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
        <div className="brand-mark">共</div>
        {loadError || '加载中…'}
        {loadError && <button onClick={connect}>重试</button>}
      </div>
    );
  const s = snapshot;
  const tasks = new Map<string, any>(s.tasks.map((t: any) => [t.id, t]));
  const task = tasks.get(selected) || s.tasks[0];
  const progress = latestRunProgress(s.events);
  const folderName = s.local_folder?.split(/[/\\]/).filter(Boolean).at(-1);
  const localOwner = typeof s.local_folder === 'string';
  function canSupplement(t: any) {
    return (
      !s.room.archived &&
      (t.requester_id === s.me.id || s.role === 'owner') &&
      !['cancelled', 'needs_human'].includes(t.state)
    );
  }
  function openSupplement(t: any) {
    setModal({
      type: 'supplement',
      title: '补充要求',
      taskId: t.id,
      text: '',
      key: requestId(),
    });
  }
  function taskLinks(id: string, label: string, showSupplement: boolean) {
    const related = tasks.get(id);
    if (!related) return null;
    return (
      <div className="task-links" key={id}>
        <button
          className="thread-link"
          onClick={() => {
            setSelected(id);
            if (narrow) setMobilePanel(true);
            else setDetails(true);
          }}
        >
          {label} →
        </button>
        {showSupplement && canSupplement(related) && (
          <button
            className="thread-link"
            onClick={() => openSupplement(related)}
          >
            补充要求
          </button>
        )}
      </div>
    );
  }
  const inviteLink =
    (s.share_origin || location.origin) +
    '/?project=' +
    encodeURIComponent(s.room.id) +
    '&invite=' +
    (modal?.token || '');
  return (
    <div className={'app-shell ' + (details ? '' : 'details-hidden')}>
      {navigation && (
        <button
          className="navigation-scrim"
          aria-label="关闭项目导航"
          onClick={() => setNavigation(false)}
        />
      )}
      <aside
        className={'sidebar ' + (navigation ? 'visible' : '')}
        inert={narrow && mobilePanel}
      >
        <div className="brand">
          <div className="brand-mark">共</div>
          <div>
            <strong>共作</strong>
          </div>
        </div>
        <Projects
          rooms={rooms}
          current={s.room.id}
          onSelect={chooseProject}
          onCreate={newProject}
        />
        <div className="sidebar-actions">
          {s.role === 'owner' && !s.room.archived && (
            <button
              className="invite-button"
              onClick={() => projectAction('invite')}
            >
              邀请成员
            </button>
          )}
          <button
            className="invite-button"
            onClick={() => {
              setNavigation(false);
              setModal({ type: 'settings', title: '设置' });
            }}
          >
            <Icon name="settings" />
            设置
          </button>
        </div>
        <div className="profile">
          <span className="avatar human">{s.me.name[0]}</span>
          <div>{s.me.name}</div>
        </div>
      </aside>
      <main className="chat" inert={navigation || (narrow && mobilePanel)}>
        <header className="chat-header">
          <button
            className="icon-button navigation-toggle"
            aria-label="项目导航"
            aria-expanded={navigation}
            onClick={() => setNavigation(!navigation)}
          >
            <Icon name="menu" />
          </button>
          <h1 title={s.room.name}>{s.room.name}</h1>
          {s.local_folder && (
            <span className="project-folder" title={s.local_folder} dir="auto">
              {folderName || s.local_folder}
            </span>
          )}
          <ProjectMenu
            name={s.room.name}
            localOwner={localOwner}
            owner={s.role === 'owner'}
            archived={!!s.room.archived}
            pinned={!!rooms.find((r) => r.id === s.room.id)?.pinned}
            onAction={projectAction}
          />
          <button
            className="icon-button details-toggle"
            aria-label="项目详情"
            title="项目详情"
            aria-expanded={narrow ? mobilePanel : details}
            onClick={() => {
              if (matchMedia('(max-width:1150px)').matches)
                setMobilePanel(!mobilePanel);
              else setDetails(!details);
            }}
          >
            <Icon name="panel" />
          </button>
        </header>
        <div className="conversation">
          {switching ? (
            <div className="empty">加载中…</div>
          ) : !events.length ? (
            <div className="empty">
              <h2>{s.room.name}</h2>
              <p>暂无消息</p>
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
              const content =
                e.payload.superseded && review
                  ? '上一版本评审已结束。'
                  : review
                    ? review.verdict === 'pass'
                      ? '评审通过。'
                      : review.findings
                          ?.map((finding: string) => '- ' + finding)
                          .join('\n') || '评审需要人工核对。'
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
                      {e.type === 'run.completed' && content.trim() && (
                        <CopyTextButton text={content} label="复制回复" />
                      )}
                    </div>
                    {e.payload.session_renewed && (
                      <div className="dispatch-label">
                        已为该 Agent 开启新会话
                      </div>
                    )}
                    {e.type === 'task.created' && (
                      <div className="dispatch-label">
                        交给 {nameOf(s, e.payload.agent_id)}
                        {e.payload.reviewer_id &&
                          ` · ${nameOf(s, e.payload.reviewer_id)} 独立评审`}
                      </div>
                    )}
                    {e.type === 'task.supplemented' && (
                      <div className="dispatch-label">补充要求</div>
                    )}
                    {e.payload.superseded && (
                      <div className="dispatch-label">上一任务版本</div>
                    )}
                    <div
                      className={
                        'message-content ' +
                        (e.type === 'run.failed' ? 'failure' : '')
                      }
                      dir="auto"
                    >
                      {isProgress ? (
                        <RunProgress
                          startedAt={e.created_at}
                          phase={e.payload.phase}
                          round={e.payload.round}
                          latest={progress.get(e.run_id)}
                        />
                      ) : e.type === 'run.completed' &&
                        !e.payload.superseded ? (
                        <AgentMessage text={content} />
                      ) : (
                        <MentionText text={content} agents={s.agents} />
                      )}
                    </div>
                    {e.payload.attachments?.map((f: any) => {
                      const url =
                        '/api/rooms/' +
                        encodeURIComponent(s.room.id) +
                        '/attachments/' +
                        encodeURIComponent(f.id);
                      return (
                        <div className="message-file" key={f.id}>
                          {f.mime.startsWith('image/') && (
                            <a href={url} target="_blank" rel="noreferrer">
                              <img loading="lazy" src={url} alt={f.name} />
                            </a>
                          )}
                          <a href={url} download={f.name}>
                            {f.name}
                          </a>
                        </div>
                      );
                    })}
                    {e.payload.artifact_id &&
                      e.payload.artifact_kind === 'patch' && (
                        <button
                          className="artifact-card"
                          onClick={() => showArtifact(e.payload.artifact_id)}
                        >
                          <span>▤</span>
                          <div>
                            <strong>查看改动</strong>
                          </div>
                          <b>↗</b>
                        </button>
                      )}
                    {e.task_id &&
                      taskLinks(
                        e.task_id,
                        '查看关联任务',
                        isProgress ||
                          e.type === 'task.created' ||
                          (e.type === 'run.completed' &&
                            e.payload.phase === 'execute' &&
                            !e.payload.superseded),
                      )}
                    {e.payload.task_ids?.map((id: string, index: number) =>
                      taskLinks(
                        id,
                        `${nameOf(s, e.payload.agent_ids[index])} 的任务`,
                        true,
                      ),
                    )}
                  </div>
                </article>
              );
            })
          )}
          <div ref={bottom} />
        </div>
        <footer className="composer-area" inert={switching}>
          {streamInterrupted && !loadError && (
            <div className="connection-status" role="status">
              实时连接中断，正在重连…
            </div>
          )}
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
          {s.room.archived ? (
            <div className="archive-banner">
              <span>项目已归档</span>
              {s.role === 'owner' && (
                <button onClick={() => projectAction('archive')}>
                  恢复项目
                </button>
              )}
            </div>
          ) : (
            <Composer
              key={`${s.me.id}:${s.room.id}`}
              agents={s.agents}
              members={s.members}
              draftKey={`chatroom-draft:${s.me.id}:${s.room.id}`}
              seed={draftSeed}
              onSend={send}
              onError={setError}
            />
          )}
        </footer>
      </main>
      <aside
        className={'inspector ' + (mobilePanel ? 'visible' : '')}
        hidden={!details && !mobilePanel}
        inert={navigation}
      >
        <div className="inspector-header">
          <h2>项目详情</h2>
          <button
            className="icon-button"
            aria-label="关闭项目详情"
            onClick={() => {
              setMobilePanel(false);
              if (!matchMedia('(max-width:1150px)').matches) setDetails(false);
            }}
          >
            <Icon name="close" />
          </button>
        </div>
        <section className="agent-monitor" aria-label="房间成员">
          <div className="section-heading">
            <h3>成员</h3>
            {s.role === 'owner' && !s.room.archived && (
              <button
                className="icon-button"
                aria-label="邀请成员"
                title="邀请成员"
                onClick={() => projectAction('invite')}
              >
                <Icon name="plus" />
              </button>
            )}
          </div>
          {s.members.map((m: any) => (
            <div className="agent-activity" key={m.id}>
              <span className="avatar human">{m.name[0]}</span>
              <div>
                <strong>
                  {m.name}
                  {m.id === s.me.id && m.name !== '你' ? ' · 你' : ''}
                </strong>
              </div>
            </div>
          ))}
          {s.agents.map((a: any) => {
            const activity = agentActivity(a, s.agent_activity || s.runs);
            return (
              <div className="agent-activity" key={a.id}>
                <span className={'avatar ' + a.provider}>
                  {a.provider === 'claude' ? '✳' : '⌘'}
                </span>
                <div>
                  <strong>{a.name}</strong>
                  <small>{a.model || '原生 CLI'}</small>
                </div>
                {a.owner_id === s.me.id && !s.room.archived && (
                  <button
                    className="thread-link"
                    onClick={async () => {
                      if (!confirm(`重置 ${a.name} 在当前项目的执行会话？`))
                        return;
                      try {
                        await post(
                          `/rooms/${encodeURIComponent(s.room.id)}/agents/${encodeURIComponent(a.id)}/reset-session`,
                          {},
                        );
                        await load();
                      } catch (e) {
                        setError((e as Error).message);
                      }
                    }}
                  >
                    重置会话
                  </button>
                )}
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
        <div className="section-heading">
          <h3>任务</h3>
        </div>
        <div className="task-list">
          {!s.tasks.length ? (
            <div className="no-tasks">暂无任务</div>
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
            {task.reviewer_id && (
              <div className="steps">
                {[
                  ['execute', '执行'],
                  ['review', '评审'],
                ].map(([phase, label], i) => {
                  const completed =
                    phase === 'execute'
                      ? !!task.artifact_id
                      : task.state === 'done';
                  return (
                    <div
                      className={'step ' + (completed ? 'completed' : '')}
                      key={phase}
                    >
                      <i>{completed ? '✓' : i + 1}</i>
                      <span>{label}</span>
                    </div>
                  );
                })}
              </div>
            )}
            {task.notify_id && (
              <p className="round">
                {task.handoff_prompt ? '完成后交给' : '完成后通知'}{' '}
                {nameOf(s, task.notify_id)}
              </p>
            )}
            {task.round > 0 && (
              <p className="round">
                返工 {task.round} / {task.max_rounds} 轮
              </p>
            )}
            {task.pending_supplement ? (
              <p className="round">补充已保存 · 当前阶段结束后继续</p>
            ) : null}
            {task.artifact_id && (
              <button
                className="secondary full"
                onClick={() => showArtifact(task.artifact_id)}
              >
                查看结果快照 ↗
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
            {canSupplement(task) && (
              <button
                className="secondary full"
                onClick={() => openSupplement(task)}
              >
                补充要求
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
        <Dialog
          title={modal.title}
          onClose={() => {
            if (!modal.busy) setModal(null);
          }}
        >
          {modal.type === 'folder' ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const editing = modal;
                setModal({ ...editing, busy: true });
                try {
                  await api('/rooms/' + editing.room + '/folder', {
                    method: 'PUT',
                    body: JSON.stringify({ path: editing.path }),
                  });
                  setModal(null);
                  await load();
                } catch (err) {
                  setModal({
                    ...editing,
                    busy: false,
                    error: (err as Error).message,
                  });
                }
              }}
            >
              <label htmlFor="folder-path">本机工作目录</label>
              <input
                autoFocus
                id="folder-path"
                value={modal.path}
                disabled={modal.busy}
                onChange={(e) => setModal({ ...modal, path: e.target.value })}
              />
              {modal.error && (
                <p role="alert" className="failure">
                  {modal.error}
                </p>
              )}
              <div className="dialog-actions">
                <button
                  type="button"
                  disabled={modal.busy}
                  onClick={() => setModal(null)}
                >
                  取消
                </button>
                <button
                  className="primary"
                  disabled={modal.busy || !modal.path.trim()}
                >
                  保存
                </button>
              </div>
            </form>
          ) : modal.type === 'project' ? (
            <form onSubmit={saveProject}>
              <label htmlFor="project-name">项目名称</label>
              <input
                id="project-name"
                autoFocus
                maxLength={80}
                value={modal.name}
                disabled={modal.busy}
                onChange={(e) => setModal({ ...modal, name: e.target.value })}
              />
              {!modal.room &&
                s.me.id === 'owner' &&
                ['127.0.0.1', 'localhost'].includes(location.hostname) && (
                  <>
                    <label htmlFor="new-folder">本机工作目录（可选）</label>
                    <input
                      id="new-folder"
                      value={modal.folder || ''}
                      disabled={modal.busy}
                      onChange={(e) =>
                        setModal({ ...modal, folder: e.target.value })
                      }
                    />
                  </>
                )}
              {!modal.room && s.owned_agents.length > 0 && (
                <fieldset>
                  <legend>Agent</legend>
                  {s.owned_agents.map((a: any) => (
                    <label className="agent-choice" key={a.id}>
                      <input
                        type="checkbox"
                        checked={modal.agents.includes(a.id)}
                        disabled={modal.busy}
                        onChange={(e) =>
                          setModal({
                            ...modal,
                            agents: e.target.checked
                              ? [...modal.agents, a.id]
                              : modal.agents.filter(
                                  (id: string) => id !== a.id,
                                ),
                          })
                        }
                      />
                      <span>
                        {a.name}
                        <small>{a.model || '原生 CLI'}</small>
                      </span>
                    </label>
                  ))}
                </fieldset>
              )}
              {modal.error && (
                <p className="failure" role="alert">
                  {modal.error}
                </p>
              )}
              <div className="dialog-actions">
                <button
                  type="button"
                  disabled={modal.busy}
                  onClick={() => setModal(null)}
                >
                  取消
                </button>
                <button
                  className="primary"
                  disabled={modal.busy || !modal.name.trim()}
                >
                  {modal.busy ? '保存中…' : modal.room ? '保存' : '创建项目'}
                </button>
              </div>
            </form>
          ) : modal.type === 'supplement' ? (
            <form onSubmit={saveSupplement}>
              <textarea
                aria-label="补充要求"
                autoFocus
                rows={4}
                maxLength={4000}
                value={modal.text}
                disabled={modal.busy}
                onChange={(e) =>
                  setModal({ ...modal, text: e.target.value, key: requestId() })
                }
              />
              {modal.error && (
                <p className="failure" role="alert">
                  {modal.error}
                </p>
              )}
              <div className="dialog-actions">
                <button
                  type="button"
                  disabled={modal.busy}
                  onClick={() => setModal(null)}
                >
                  取消
                </button>
                <button
                  className="primary"
                  disabled={modal.busy || !modal.text.trim()}
                >
                  {modal.busy ? '保存中…' : '保存'}
                </button>
              </div>
            </form>
          ) : modal.type === 'settings' ? (
            <>
              <div className="setting-row">
                <label htmlFor="theme">外观</label>
                <select
                  id="theme"
                  value={theme}
                  onChange={(e) => setTheme(e.target.value)}
                >
                  <option value="system">跟随系统</option>
                  <option value="light">浅色</option>
                  <option value="dark">深色</option>
                </select>
              </div>
              <button
                className="setting-row"
                onClick={() => projectAction('agents')}
              >
                <span>Agent</span>
                <Icon name="chevron" />
              </button>
              <button
                className="setting-row"
                disabled={!s.share_origin}
                onClick={pairPhone}
              >
                <span>连接手机</span>
                <Icon name="chevron" />
              </button>
            </>
          ) : modal.type === 'artifact' ? (
            <>
              <p className="hash-label">SHA-256 · {modal.sha}</p>
              <pre>{modal.content}</pre>
            </>
          ) : modal.type === 'connector' ? (
            <>
              <p>
                Agent
                在你自己的机器运行。接入并授权后，房间成员可派发当前项目的任务。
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
              {s.owned_agents
                .map((a: any) => ({
                  ...a,
                  active: s.agents.find((b: any) => b.id === a.id)?.active || 0,
                }))
                .map((a: any) => (
                  <button
                    className="secondary full"
                    key={a.id}
                    onClick={async () => {
                      try {
                        await post(`/rooms/${s.room.id}/agents/${a.id}`, {
                          active: !a.active,
                        });
                        await load();
                      } catch (e) {
                        setError((e as Error).message);
                      }
                    }}
                  >
                    {a.name} · {a.active ? '撤销房间调用权限' : '允许房间调用'}
                  </button>
                ))}
            </>
          ) : (
            <>
              <p>
                {modal.type === 'pair'
                  ? '用自己的手机扫码，在浏览器打开。局域网地址需要连同一 Wi-Fi，在外使用移动数据时需要可从外网访问的地址或已连接的专用网络。链接十分钟内有效，仅可使用一次，扫码后将以你的身份进入房间。'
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
                        const result = await post(
                          `/rooms/${s.room.id}/invites`,
                          {
                            name: inviteName.trim(),
                          },
                        );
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
        </Dialog>
      )}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
