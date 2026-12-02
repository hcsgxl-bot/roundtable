import React, { useState, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { requestId, copyText } from './browser.ts';
import qrcode from 'qrcode-generator';
import type { FileInput } from '../../../packages/contracts/index.ts';
import { Composer, MentionText } from './Composer.tsx';
import { conversationEvents, latestRunProgress } from './activity.ts';
import { AgentMessage, CopyTextButton } from './AgentMessage.tsx';
import { RunProgress } from './RunProgress.tsx';
import { Projects } from './Projects.tsx';
import { Dialog, Icon, ProjectMenu } from './ui.tsx';
import { PreviewPane, clientPreviewKind } from './PreviewPane.tsx';
import type { PreviewItem } from './PreviewPane.tsx';
import { RoomPane } from './RoomPane.tsx';
import {
  dict,
  displayUserName,
  formatRunUsage,
  loadLocale,
  saveLocale,
} from './i18n.ts';
import type { Locale } from './i18n.ts';

function qrImage(url: string) {
  const code = qrcode(0, 'M');
  code.addData(url);
  code.make();
  return code.createDataURL(5, 20);
}

const nameOf = (s: any, id: string, locale: Locale) => {
  const t = dict(locale);
  if (id === 'system') return t.brandName;
  const agent = s.agents.find((a: any) => a.id === id);
  if (agent) return agent.name;
  const member = s.members.find((m: any) => m.id === id);
  return member ? displayUserName(member, locale) : t.memberFallback;
};
class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
async function api(path: string, options: any = {}) {
  const t = dict(loadLocale());
  const response = await fetch('/api' + path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  }).catch(() => {
    throw new ApiError(t.connectFailed, 0);
  });
  const body = await response.json().catch(() => {
    throw new ApiError(t.badResponse, response.status);
  });
  if (!response.ok)
    throw new ApiError(body.error || t.requestFailed, response.status);
  return body;
}
const post = (path: string, body: any) =>
  api(path, { method: 'POST', body: JSON.stringify(body) });
function App() {
  const [rooms, setRooms] = useState<any[]>([]),
    [switching, setSwitching] = useState(false),
    [navigation, setNavigation] = useState(false),
    [details, setDetails] = useState(() => {
      try {
        return localStorage.getItem('roundtable-inspector') === 'open';
      } catch {
        return false;
      }
    });
  useEffect(() => {
    try {
      localStorage.setItem('roundtable-inspector', details ? 'open' : 'closed');
    } catch {}
  }, [details]);
  const [inspectorTab, setInspectorTab] = useState<'preview' | 'room'>('room');
  const [preview, setPreview] = useState<PreviewItem | null>(null),
    [previewLoading, setPreviewLoading] = useState(false),
    [previewError, setPreviewError] = useState('');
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
  const [locale, setLocale] = useState<Locale>(loadLocale);
  const t = dict(locale);
  useEffect(() => {
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    saveLocale(locale);
  }, [locale]);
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
  const [modal, setModal] = useState<any>(null),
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
      if (!room) throw new Error(dict(loadLocale()).noAccessibleProjects);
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
    } catch (e) {
      if (generation !== loadGeneration.current) return;
      roomRef.current = loadedRoomRef.current;
      setLoadError(
        e instanceof ApiError && e.status === 0 && loadedRoomRef.current
          ? dict(loadLocale()).reconnecting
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
    setPreview(null);
    setPreviewError('');
    setPreviewLoading(false);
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
    document.title = snapshot
      ? `${snapshot.room.name} · ${t.brandName}`
      : t.brandName;
  }, [snapshot?.room.id, snapshot?.room.name, t.brandName]);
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
    await post('/rooms/' + encodeURIComponent(room) + '/dispatches', {
      text,
      key,
      attachments,
    });
    if (roomRef.current !== room) return;
    await load();
  }
  async function action(task: any, kind: string) {
    if (kind === 'retry' && !confirm(t.retryConfirm)) return;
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
  function openInspector(tab: 'preview' | 'room') {
    setInspectorTab(tab);
    if (matchMedia('(max-width:1150px)').matches) setMobilePanel(true);
    else setDetails(true);
  }
  async function showArtifact(id: string) {
    openInspector('preview');
    setPreviewLoading(true);
    setPreviewError('');
    try {
      const a = await api(`/artifacts/${id}`);
      let parsed: any = null;
      try {
        parsed = JSON.parse(a.content);
      } catch {}
      setPreview({
        kind: 'diff',
        title: t.viewDiff,
        sha: a.sha256,
        summary:
          typeof parsed?.summary === 'string' ? parsed.summary : a.content,
        warnings: Array.isArray(parsed?.warnings) ? parsed.warnings : [],
        patch: typeof parsed?.patch === 'string' ? parsed.patch : '',
        files: Array.isArray(parsed?.files) ? parsed.files : [],
      });
    } catch (e) {
      setPreviewError((e as Error).message);
    } finally {
      setPreviewLoading(false);
    }
  }
  async function openProjectFile(relPath: string) {
    if (!snapshot) return;
    openInspector('preview');
    setPreviewLoading(true);
    setPreviewError('');
    try {
      const roomId = snapshot.room.id;
      const data = await api(
        `/rooms/${encodeURIComponent(roomId)}/file?path=${encodeURIComponent(relPath)}`,
      );
      if (data.kind === 'image' || data.kind === 'pdf') {
        setPreview({
          kind: data.kind,
          title: data.name,
          subtitle: data.path,
          url: data.rawUrl,
          downloadUrl: `${data.rawUrl}&download=1`,
        });
      } else if (data.kind === 'markdown') {
        setPreview({
          kind: 'markdown',
          title: data.name,
          subtitle: data.path,
          content: data.content,
        });
      } else {
        setPreview({
          kind: 'code',
          title: data.name,
          subtitle: data.path,
          language: data.language,
          content: data.content,
        });
      }
    } catch (e) {
      setPreviewError((e as Error).message);
    } finally {
      setPreviewLoading(false);
    }
  }
  async function openAttachment(file: {
    id: string;
    name: string;
    mime: string;
  }) {
    if (!snapshot) return;
    const url =
      '/api/rooms/' +
      encodeURIComponent(snapshot.room.id) +
      '/attachments/' +
      encodeURIComponent(file.id);
    const detected = clientPreviewKind(file.name, file.mime);
    if (!detected.kind) return;
    openInspector('preview');
    setPreviewError('');
    if (detected.kind === 'image') {
      setPreviewLoading(false);
      setPreview({
        kind: 'image',
        title: file.name,
        url,
        downloadUrl: url,
      });
      return;
    }
    if (detected.kind === 'pdf') {
      setPreviewLoading(false);
      setPreview({
        kind: 'pdf',
        title: file.name,
        url: `${url}?inline=1`,
        downloadUrl: url,
      });
      return;
    }
    setPreviewLoading(true);
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(t.requestFailed);
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > 512 * 1024)
        throw new Error(t.fileTooLargeToPreview);
      if (new Uint8Array(buffer).includes(0))
        throw new Error(t.binaryNotSupported);
      const content = new TextDecoder().decode(buffer);
      if (detected.kind === 'markdown') {
        setPreview({
          kind: 'markdown',
          title: file.name,
          content,
          downloadUrl: url,
        });
      } else {
        setPreview({
          kind: 'code',
          title: file.name,
          language: detected.language,
          content,
          downloadUrl: url,
        });
      }
    } catch (e) {
      setPreviewError((e as Error).message);
    } finally {
      setPreviewLoading(false);
    }
  }
  async function connectAgent() {
    try {
      const c = await post('/connectors', {
        name: inviteName.trim() || t.defaultMachineName,
      });
      const config = {
        url: snapshot.share_origin || location.origin,
        token: c.token,
        room: snapshot.room.id,
        profiles: [
          {
            id: 'claude-' + requestId(),
            name: inviteName.trim() || t.defaultClaudeName,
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
        title: t.connectAgentTitle,
        content: JSON.stringify(config, null, 2),
      });
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function pairPhone() {
    try {
      const { token } = await post('/session/pair', {});
      setModal({ type: 'pair', title: t.pairPhoneTitle, token });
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
      title: t.newProjectTitle,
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
        title: t.renameProjectTitle,
        room: room.id,
        name: room.name,
      });
    if (kind === 'invite') {
      setInviteName('');
      setModal({ type: 'invite', title: t.inviteMemberTitle });
    }
    if (kind === 'agents') {
      setInviteName('');
      setModal({ type: 'connector', title: t.manageAgentsTitle });
    }
    try {
      if (kind === 'folder') {
        const { path } = await api('/rooms/' + room.id + '/folder');
        setModal({
          type: 'folder',
          title: t.projectFolderTitle,
          room: room.id,
          path,
        });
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
        <div className="brand-mark">{t.brandMark}</div>
        <h1>{t.joinProject}</h1>
        <input
          aria-label={t.inviteTokenLabel}
          value={inviteInput}
          onChange={(e) => setInviteInput(e.target.value)}
          placeholder={t.inviteTokenPlaceholder}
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
          {t.joinWorkspace}
        </button>
        {error && <p role="alert">{error}</p>}
      </div>
    );
  if (!snapshot)
    return (
      <div className="loading">
        <div className="brand-mark">{t.brandMark}</div>
        {loadError || t.loading}
        {loadError && <button onClick={connect}>{t.retry}</button>}
      </div>
    );
  const s = snapshot;
  const tasks = new Map<string, any>(
    s.tasks.map((item: any) => [item.id, item]),
  );
  const activeStates = new Set([
    'queued',
    'implementing',
    'reviewing',
    'needs_human',
  ]);
  const activeTasks = s.tasks.filter((item: any) =>
    activeStates.has(item.state),
  );
  const hasNeedsHuman = activeTasks.some(
    (item: any) => item.state === 'needs_human',
  );
  const progress = latestRunProgress(s.events);
  const folderName = s.local_folder?.split(/[/\\]/).filter(Boolean).at(-1);
  const localOwner = typeof s.local_folder === 'string';
  function canSupplement(item: any) {
    return (
      !s.room.archived &&
      (item.requester_id === s.me.id || s.role === 'owner') &&
      !['cancelled', 'needs_human'].includes(item.state)
    );
  }
  function openSupplement(item: any) {
    setModal({
      type: 'supplement',
      title: t.supplementTitle,
      taskId: item.id,
      text: '',
      key: requestId(),
    });
  }
  function taskLinks(id: string, label: string, showSupplement: boolean) {
    const related = tasks.get(id);
    if (!related || !activeStates.has(related.state)) return null;
    return (
      <div className="task-links" key={id}>
        <button className="thread-link" onClick={() => openInspector('room')}>
          {label} →
        </button>
        {showSupplement && canSupplement(related) && (
          <button
            className="thread-link"
            onClick={() => openSupplement(related)}
          >
            {t.supplementTitle}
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
  const meName = displayUserName(s.me, locale);
  const previewOpen = details && inspectorTab === 'preview' && preview !== null;
  return (
    <div
      className={
        'app-shell ' +
        (details ? (previewOpen ? 'preview-open' : '') : 'details-hidden')
      }
    >
      {navigation && (
        <button
          className="navigation-scrim"
          aria-label={t.closeNav}
          onClick={() => setNavigation(false)}
        />
      )}
      <aside
        className={'sidebar ' + (navigation ? 'visible' : '')}
        inert={narrow && mobilePanel}
      >
        <div className="brand">
          <div className="brand-mark">{t.brandMark}</div>
          <div>
            <strong>{t.brandName}</strong>
          </div>
        </div>
        <Projects
          rooms={rooms}
          current={s.room.id}
          onSelect={chooseProject}
          onCreate={newProject}
          locale={locale}
        />
        <div className="sidebar-actions">
          {s.role === 'owner' && !s.room.archived && (
            <button
              className="invite-button"
              onClick={() => projectAction('invite')}
            >
              {t.inviteMember}
            </button>
          )}
          <button
            className="invite-button"
            onClick={() => {
              setNavigation(false);
              setModal({ type: 'settings', title: t.settings });
            }}
          >
            <Icon name="settings" />
            {t.settings}
          </button>
        </div>
        <div className="profile">
          <span className="avatar human">{meName[0]}</span>
          <div>{meName}</div>
        </div>
      </aside>
      <main className="chat" inert={navigation || (narrow && mobilePanel)}>
        <header className="chat-header">
          <button
            className="icon-button navigation-toggle"
            aria-label={t.projectNav}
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
            locale={locale}
          />
          <button
            className="icon-button details-toggle"
            aria-label={t.projectDetails}
            title={t.projectDetails}
            aria-expanded={narrow ? mobilePanel : details}
            onClick={() => {
              if (matchMedia('(max-width:1150px)').matches)
                setMobilePanel(!mobilePanel);
              else setDetails(!details);
            }}
          >
            <Icon name="panel" />
            {activeTasks.length > 0 && (
              <span
                className={
                  'active-dot ' + (hasNeedsHuman ? 'danger' : 'working')
                }
              />
            )}
          </button>
        </header>
        <div className="conversation">
          {switching ? (
            <div className="empty">{t.loading}</div>
          ) : !events.length ? (
            <div className="empty">
              <h2>{s.room.name}</h2>
              <p>{t.noMessages}</p>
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
                    {e.payload.text || t.taskUpdated}
                  </div>
                );
              const review = e.payload.review;
              const content =
                e.payload.superseded && review
                  ? t.prevReviewEnded
                  : review
                    ? review.verdict === 'pass'
                      ? t.reviewPassed
                      : review.findings
                          ?.map((finding: string) => '- ' + finding)
                          .join('\n') || t.reviewNeedsHuman
                    : e.payload.text || '';
              const actorName = nameOf(s, e.actor_id, locale);
              const runUsageInfo =
                e.type === 'run.completed' && e.payload.usage
                  ? formatRunUsage(e.payload.usage, locale)
                  : null;
              return (
                <article
                  className={'message ' + (isProgress ? 'progress' : '')}
                  key={e.seq}
                >
                  <span className={'avatar ' + (a?.provider || 'human')}>
                    {a ? (a.provider === 'claude' ? '✳' : '⌘') : actorName[0]}
                  </span>
                  <div className="message-body">
                    <div className="message-heading">
                      <strong>{actorName}</strong>
                      {a && <span className="agent-badge">AGENT</span>}
                      <time>
                        {new Date(e.created_at).toLocaleTimeString(
                          locale === 'zh' ? 'zh-CN' : 'en-US',
                          {
                            hour: '2-digit',
                            minute: '2-digit',
                          },
                        )}
                      </time>
                      {(e.payload.model ||
                        runUsageInfo?.text ||
                        (e.type === 'run.completed' && content.trim())) && (
                        <span className="message-meta">
                          {e.payload.model && (
                            <span className="model-label">
                              {e.payload.model}
                            </span>
                          )}
                          {runUsageInfo?.text && (
                            <span
                              className="usage-pill"
                              title={runUsageInfo.title}
                            >
                              {runUsageInfo.text}
                            </span>
                          )}
                          {e.type === 'run.completed' && content.trim() && (
                            <CopyTextButton
                              text={content}
                              label={t.copyReply}
                              locale={locale}
                            />
                          )}
                        </span>
                      )}
                    </div>
                    {e.payload.session_renewed && (
                      <div className="dispatch-label">{t.sessionRenewed}</div>
                    )}
                    {e.type === 'task.created' && (
                      <div className="dispatch-label">
                        {t.assignedTo(
                          nameOf(s, e.payload.agent_id, locale),
                          e.payload.reviewer_id
                            ? nameOf(s, e.payload.reviewer_id, locale)
                            : undefined,
                        )}
                      </div>
                    )}
                    {e.type === 'task.supplemented' && (
                      <div className="dispatch-label">{t.supplementTitle}</div>
                    )}
                    {e.payload.superseded && (
                      <div className="dispatch-label">{t.previousVersion}</div>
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
                          locale={locale}
                        />
                      ) : e.type === 'run.completed' &&
                        !e.payload.superseded ? (
                        <AgentMessage text={content} locale={locale} />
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
                      const canPreview =
                        clientPreviewKind(f.name, f.mime).kind !== null;
                      return (
                        <div className="message-file" key={f.id}>
                          {f.mime.startsWith('image/') && (
                            <button
                              type="button"
                              className="message-image-btn"
                              onClick={() => openAttachment(f)}
                            >
                              <img loading="lazy" src={url} alt={f.name} />
                            </button>
                          )}
                          <div className="message-file-row">
                            <a href={url} download={f.name}>
                              {f.name}
                            </a>
                            {canPreview && !f.mime.startsWith('image/') && (
                              <button
                                type="button"
                                className="thread-link"
                                onClick={() => openAttachment(f)}
                              >
                                {t.previewButton}
                              </button>
                            )}
                          </div>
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
                            <strong>{t.viewDiff}</strong>
                          </div>
                          <b>↗</b>
                        </button>
                      )}
                    {e.task_id &&
                      taskLinks(
                        e.task_id,
                        t.viewActiveTask,
                        isProgress ||
                          e.type === 'task.created' ||
                          (e.type === 'run.completed' &&
                            e.payload.phase === 'execute' &&
                            !e.payload.superseded),
                      )}
                    {e.payload.task_ids?.map((id: string, index: number) =>
                      taskLinks(
                        id,
                        t.agentsTask(
                          nameOf(s, e.payload.agent_ids[index], locale),
                        ),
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
              {t.streamInterrupted}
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
              <span>{t.projectArchived}</span>
              {s.role === 'owner' && (
                <button onClick={() => projectAction('archive')}>
                  {t.restoreProject}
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
              locale={locale}
            />
          )}
        </footer>
      </main>
      <aside
        className={
          'inspector ' +
          (mobilePanel ? 'visible ' : '') +
          (inspectorTab === 'preview' && preview ? 'wide' : '')
        }
        hidden={!details && !mobilePanel}
        inert={navigation}
      >
        <div className="inspector-header">
          <div
            className="inspector-tabs"
            role="tablist"
            aria-label={t.projectDetails}
          >
            <button
              type="button"
              role="tab"
              aria-selected={inspectorTab === 'preview'}
              className={
                'inspector-tab ' + (inspectorTab === 'preview' ? 'active' : '')
              }
              onClick={() => setInspectorTab('preview')}
            >
              {t.tabPreview}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inspectorTab === 'room'}
              className={
                'inspector-tab ' + (inspectorTab === 'room' ? 'active' : '')
              }
              onClick={() => setInspectorTab('room')}
            >
              {t.tabRoom}
              {activeTasks.length > 0 && (
                <span className="tab-count">{activeTasks.length}</span>
              )}
            </button>
          </div>
          <button
            className="icon-button"
            aria-label={t.closeDetails}
            onClick={() => {
              setMobilePanel(false);
              if (!matchMedia('(max-width:1150px)').matches) setDetails(false);
            }}
          >
            <Icon name="close" />
          </button>
        </div>
        {inspectorTab === 'preview' ? (
          <PreviewPane
            roomId={s.room.id}
            refreshKey={s.events.at(-1)?.seq || 0}
            active={(details || mobilePanel) && inspectorTab === 'preview'}
            events={s.events}
            item={preview}
            loading={previewLoading}
            error={previewError}
            locale={locale}
            onClear={() => {
              setPreview(null);
              setPreviewError('');
            }}
            onOpenProjectFile={openProjectFile}
            onOpenArtifact={showArtifact}
            onOpenAttachment={openAttachment}
          />
        ) : (
          <RoomPane
            snapshot={s}
            locale={locale}
            progress={progress}
            canSupplement={canSupplement}
            nameOf={nameOf}
            onInvite={() => projectAction('invite')}
            onResetSession={async (a) => {
              if (!confirm(t.resetSessionConfirm(a.name))) return;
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
            onOpenDiff={showArtifact}
            onAction={action}
            onSupplement={openSupplement}
          />
        )}
      </aside>
      {modal && (
        <Dialog
          title={modal.type === 'settings' ? t.settings : modal.title}
          locale={locale}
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
              <label htmlFor="folder-path">{t.localFolderLabel}</label>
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
                  {t.cancel}
                </button>
                <button
                  className="primary"
                  disabled={modal.busy || !modal.path.trim()}
                >
                  {t.save}
                </button>
              </div>
            </form>
          ) : modal.type === 'project' ? (
            <form onSubmit={saveProject}>
              <label htmlFor="project-name">{t.projectNameLabel}</label>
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
                    <label htmlFor="new-folder">{t.localFolderOptional}</label>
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
                        <small>{a.model || t.nativeCli}</small>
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
                  {t.cancel}
                </button>
                <button
                  className="primary"
                  disabled={modal.busy || !modal.name.trim()}
                >
                  {modal.busy
                    ? t.saving
                    : modal.room
                      ? t.save
                      : t.createProject}
                </button>
              </div>
            </form>
          ) : modal.type === 'supplement' ? (
            <form onSubmit={saveSupplement}>
              <textarea
                aria-label={t.supplementAria}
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
                  {t.cancel}
                </button>
                <button
                  className="primary"
                  disabled={modal.busy || !modal.text.trim()}
                >
                  {modal.busy ? t.saving : t.save}
                </button>
              </div>
            </form>
          ) : modal.type === 'settings' ? (
            <>
              <div className="setting-row">
                <label htmlFor="theme">{t.appearance}</label>
                <select
                  id="theme"
                  value={theme}
                  onChange={(e) => setTheme(e.target.value)}
                >
                  <option value="system">{t.themeSystem}</option>
                  <option value="light">{t.themeLight}</option>
                  <option value="dark">{t.themeDark}</option>
                </select>
              </div>
              <div className="setting-row">
                <label htmlFor="language">{t.language}</label>
                <select
                  id="language"
                  value={locale}
                  onChange={(e) => setLocale(e.target.value as Locale)}
                >
                  <option value="en">English</option>
                  <option value="zh">中文</option>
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
                <span>{t.connectPhone}</span>
                <Icon name="chevron" />
              </button>
            </>
          ) : modal.type === 'connector' ? (
            <>
              <p>{t.connectorIntro}</p>
              {modal.content ? (
                <>
                  <p>{t.connectorInstructions}</p>
                  <pre>{modal.content}</pre>
                  <button
                    className="primary full"
                    onClick={() => copy(modal.content)}
                  >
                    {t.copyConnectorConfig}
                  </button>
                </>
              ) : (
                <>
                  <input
                    aria-label={t.agentNameAria}
                    placeholder={t.defaultClaudeName}
                    value={inviteName}
                    onChange={(e) => setInviteName(e.target.value)}
                  />
                  <button className="primary full" onClick={connectAgent}>
                    {t.createConnectorToken}
                  </button>
                </>
              )}
              <p>{t.myRoomGrants}</p>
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
                    {a.name} · {a.active ? t.revokeRoomGrant : t.allowRoomGrant}
                  </button>
                ))}
            </>
          ) : (
            <>
              <p>{modal.type === 'pair' ? t.pairDesc : t.inviteDesc}</p>
              {modal.token ? (
                <>
                  <img
                    className="invite-qr"
                    src={qrImage(inviteLink)}
                    alt={t.qrAlt}
                  />
                  <label>{t.inviteLinkLabel}</label>
                  <input
                    readOnly
                    aria-label={t.joinLinkAria}
                    value={inviteLink}
                  />
                  <button
                    className="primary full"
                    onClick={() => copy(inviteLink)}
                  >
                    {t.copyInviteLink}
                  </button>
                </>
              ) : (
                <>
                  <input
                    autoFocus
                    placeholder={t.collaboratorNamePlaceholder}
                    aria-label={t.collaboratorNameAria}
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
                    {t.createInvite}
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
