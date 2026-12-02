import type {
  RateLimitSnapshot,
  RunUsage,
} from '../../../packages/contracts/index.ts';

export type Locale = 'en' | 'zh';

const LOCALE_KEY = 'roundtable-locale';

export function loadLocale(): Locale {
  try {
    return localStorage.getItem(LOCALE_KEY) === 'zh' ? 'zh' : 'en';
  } catch {
    return 'en';
  }
}

export function saveLocale(locale: Locale) {
  try {
    localStorage.setItem(LOCALE_KEY, locale);
  } catch {}
}

export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n < 1000) return String(Math.round(n));
  if (n < 100000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  if (n < 1000000) return Math.round(n / 1000) + 'k';
  return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
}

export function formatCacheRate(read: number, input: number): string {
  if (!Number.isFinite(input) || input <= 0) return '0%';
  return Math.min(100, Math.round((read / input) * 100)) + '%';
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 1) return '<1s';
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m}m ${rem}s` : `${m}m`;
}

export function formatResetTime(ms: number, locale: Locale): string {
  return new Date(ms).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function windowLabel(windowMinutes: number, locale: Locale): string {
  if (windowMinutes >= 1440) {
    const days = Math.round(windowMinutes / 1440);
    if (days === 7) return locale === 'zh' ? '本周' : 'Weekly';
    return locale === 'zh' ? `${days}天` : `${days}d`;
  }
  if (windowMinutes >= 60) return `${Math.round(windowMinutes / 60)}h`;
  return `${windowMinutes}m`;
}

export function formatRateLimits(rl: RateLimitSnapshot, locale: Locale) {
  const sorted = [...rl.windows].sort(
    (a, b) => b.windowMinutes - a.windowMinutes,
  );
  const text = sorted
    .map((w) => {
      const left = Math.max(0, Math.min(100, Math.round(100 - w.usedPercent)));
      const label = windowLabel(w.windowMinutes, locale);
      return locale === 'zh'
        ? `${label}剩余 ${left}%`
        : `${label}: ${left}% left`;
    })
    .join(' · ');
  const resetLines = sorted
    .filter((w) => w.resetsAt)
    .map((w) => {
      const label = windowLabel(w.windowMinutes, locale);
      const when = formatResetTime(w.resetsAt!, locale);
      return locale === 'zh'
        ? `${label}重置：${when}`
        : `${label} resets: ${when}`;
    });
  const captured = formatResetTime(rl.capturedAt, locale);
  const title = [
    locale === 'zh'
      ? `截至最近运行：${captured}`
      : `As of last run: ${captured}`,
    ...resetLines,
  ].join('\n');
  return { text, title };
}

export function formatSessionStats(
  s: {
    turns: number;
    inputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens?: number;
    outputTokens: number;
    costUsd?: number;
  },
  locale: Locale,
) {
  const rate = formatCacheRate(s.cacheReadTokens, s.inputTokens);
  const inStr = formatTokens(s.inputTokens);
  const outStr = formatTokens(s.outputTokens);
  const text =
    locale === 'zh'
      ? `会话 · ${s.turns} 轮 · ${rate} 缓存 · ${inStr} 输入 / ${outStr} 输出`
      : `Session · ${s.turns} ${s.turns === 1 ? 'turn' : 'turns'} · ${rate} cached · ${inStr} in / ${outStr} out`;
  const parts = [
    locale === 'zh'
      ? `输入 ${s.inputTokens.toLocaleString()} · 缓存命中 ${s.cacheReadTokens.toLocaleString()} · 输出 ${s.outputTokens.toLocaleString()}`
      : `Input ${s.inputTokens.toLocaleString()} · Cached ${s.cacheReadTokens.toLocaleString()} · Output ${s.outputTokens.toLocaleString()}`,
  ];
  if (s.cacheWriteTokens)
    parts.push(
      locale === 'zh'
        ? `缓存写入 ${s.cacheWriteTokens.toLocaleString()}`
        : `Cache write ${s.cacheWriteTokens.toLocaleString()}`,
    );
  if (typeof s.costUsd === 'number') parts.push(`$${s.costUsd.toFixed(4)}`);
  return { text, title: parts.join(' · ') };
}

export function formatWeeklyLocal(
  w: {
    runs: number;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    costUsd?: number;
  },
  locale: Locale,
) {
  const total = formatTokens(w.inputTokens + w.outputTokens);
  const rate = formatCacheRate(w.cacheReadTokens, w.inputTokens);
  return locale === 'zh'
    ? `7天本地: ${total} (${rate} 缓存)`
    : `7d local: ${total} (${rate} cached)`;
}

export function formatRunUsage(u: RunUsage, locale: Locale) {
  const parts: string[] = [];
  if (u.inputTokens > 0) {
    if (u.cacheReadTokens > 0) {
      const rate = formatCacheRate(u.cacheReadTokens, u.inputTokens);
      parts.push(locale === 'zh' ? `${rate} 缓存` : `${rate} cached`);
    } else {
      parts.push(
        locale === 'zh'
          ? `${formatTokens(u.inputTokens)} 输入`
          : `${formatTokens(u.inputTokens)} in`,
      );
    }
  }
  if (typeof u.durationMs === 'number')
    parts.push(formatDuration(u.durationMs));
  const detail = [
    locale === 'zh'
      ? `输入 ${u.inputTokens.toLocaleString()} · 缓存 ${u.cacheReadTokens.toLocaleString()} · 输出 ${u.outputTokens.toLocaleString()}`
      : `Input ${u.inputTokens.toLocaleString()} · Cached ${u.cacheReadTokens.toLocaleString()} · Output ${u.outputTokens.toLocaleString()}`,
    typeof u.costUsd === 'number' ? `$${u.costUsd.toFixed(4)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return { text: parts.join(' · '), title: detail };
}

export function displayUserName(
  member: { id: string; name: string },
  locale: Locale,
): string {
  if (member.id === 'owner' && member.name === '你' && locale === 'en')
    return 'You';
  return member.name;
}

const en = {
  brandName: 'Roundtable',
  brandMark: 'R',
  you: 'You',
  memberFallback: 'Member',
  nativeCli: 'Native CLI',
  defaultMachineName: 'My machine',
  defaultClaudeName: 'My Claude',
  stateLabels: {
    queued: 'Queued',
    implementing: 'Running',
    reviewing: 'Reviewing',
    done: 'Done',
    needs_human: 'Needs attention',
    cancelled: 'Stopped',
  } as Record<string, string>,
  activityTitles: {
    offline: 'Connector heartbeat lost',
    disabled: 'Disabled in this project',
    online: 'Connector online',
  },
  runProgress: {
    review: 'Reviewing',
    notify: 'Notifying',
    handoff: 'Handoff',
    execute: 'Working',
    fallback: 'Working',
    reworkRound: (round: number) => `Rework #${round}`,
    elapsed: ' · elapsed ',
    latestProgress: 'Latest progress',
  },
  agentMessage: {
    copied: 'Copied',
    copyManually: 'Select text to copy manually',
    code: 'Code',
    copyCode: 'Copy code',
    copyReply: 'Copy reply',
  },
  projects: {
    heading: 'Projects',
    searchProjects: 'Search projects',
    newProject: 'New project',
    searchProjectName: 'Search project name',
    noMatches: 'No matching projects',
    noProjects: 'No projects',
    archived: 'Archived',
  },
  ui: {
    closeDialog: 'Close dialog',
    menuAria: (name: string) => `${name} project menu`,
    menuTitle: 'Project menu',
    menu: {
      folder: 'Project folder…',
      rename: 'Rename…',
      pin: 'Pin',
      unpin: 'Unpin',
      invite: 'Invite member…',
      agents: 'Manage Agents…',
      archive: 'Archive project',
      restore: 'Restore project',
    } as Record<string, string>,
  },
  composer: {
    attachmentLimit: 'Up to 4 attachments, 4 MiB each, 10 MiB total',
    attachmentReadFailed: 'Failed to read attachment',
    selectAgent: 'Select an agent to mention',
    inputAria: 'Task or message',
    placeholder: 'Message…',
    dispatchPreviewAria: 'Dispatch preview',
    previewReview: (exec: string, rev: string) =>
      `@${exec} executes → @${rev} reviews`,
    previewRelay: (exec: string, rec: string, handoff: boolean) =>
      `@${exec} executes → ${handoff ? 'handoff to' : 'notify'} @${rec}`,
    previewBroadcast: (handles: string[]) =>
      `${handles.map((h) => '@' + h).join(', ')} run separately`,
    removeAttachment: (name: string) => `Remove ${name}`,
    selectAttachments: 'Select attachments',
    addAttachment: 'Add attachment',
    mentionAgent: 'Mention agent',
    sendShortcut: 'Ctrl / ⌘ + Enter',
    sendTitle: 'Ctrl or ⌘ + Enter to send',
    sending: 'Sending',
    send: 'Send',
  },
  connectFailed: 'Unable to reach Roundtable',
  badResponse: 'Unexpected response from server',
  requestFailed: 'Request failed',
  noAccessibleProjects: 'No accessible projects',
  reconnecting: 'Unable to reach Roundtable, retrying…',
  retryConfirm:
    'Verify whether the previous run modified files before starting a new run. Continue?',
  artifactTitle: 'Artifact Snapshot',
  snapshotNotes: '\n\nSnapshot notes:\n',
  connectAgentTitle: 'Connect My Agent',
  pairPhoneTitle: 'Pair Phone',
  newProjectTitle: 'New Project',
  renameProjectTitle: 'Rename Project',
  inviteMemberTitle: 'Invite Member',
  manageAgentsTitle: 'Manage Agents',
  projectFolderTitle: 'Project Folder',
  joinProject: 'Join Project',
  inviteTokenLabel: 'Invite token',
  inviteTokenPlaceholder: 'Paste invite token',
  joinWorkspace: 'Join Roundtable',
  loading: 'Loading…',
  retry: 'Retry',
  supplementTitle: 'Add Requirement',
  supplementAria: 'Additional requirement',
  closeNav: 'Close project navigation',
  inviteMember: 'Invite member',
  settings: 'Settings',
  projectNav: 'Project navigation',
  projectDetails: 'Project details',
  closeDetails: 'Close project details',
  noMessages: 'No messages yet',
  taskUpdated: 'Task updated',
  prevReviewEnded: 'Previous review finished.',
  reviewPassed: 'Review passed.',
  reviewNeedsHuman: 'Review requires manual check.',
  copyReply: 'Copy reply',
  sessionRenewed: 'Started a new session for this agent',
  assignedTo: (agent: string, rev?: string) =>
    rev ? `Assigned to ${agent} · ${rev} reviews` : `Assigned to ${agent}`,
  previousVersion: 'Previous task version',
  viewDiff: 'View diff',
  viewTask: 'View task',
  viewActiveTask: 'View active task',
  agentsTask: (agent: string) => `${agent}'s task`,
  tabPreview: 'Preview',
  tabRoom: 'Room',
  activeTasks: 'Active Tasks',
  noActiveTasks: 'No active tasks',
  filesHeading: 'Project Files',
  recentHeading: 'Recent in Room',
  backToFiles: 'Files',
  previewEmpty: 'Select a file, attachment, or diff to preview',
  folderUnavailable: 'No local folder bound to this room',
  rawSource: 'Raw',
  renderedView: 'Rendered',
  openNewTab: 'Open',
  download: 'Download',
  previewButton: 'Preview',
  pdfHint:
    'If PDF does not render inline on this device, open or download it above.',
  untrackedFiles: 'New files',
  noDiffChanges: 'No patch changes recorded',
  copyDiff: 'Copy diff',
  copyCode: 'Copy',
  parentFolder: 'Parent folder',
  emptyFolder: 'Empty folder',
  fileTooLargeToPreview: 'File is too large to preview inline',
  binaryNotSupported: 'Binary file cannot be previewed as text',
  streamInterrupted: 'Live connection lost, reconnecting…',
  projectArchived: 'Project archived',
  restoreProject: 'Restore project',
  roomMembersAria: 'Room members',
  members: 'Members',
  resetSessionConfirm: (name: string) =>
    `Reset ${name}'s execution session in this project?`,
  resetSession: 'Reset session',
  tasks: 'Tasks',
  noTasks: 'No tasks',
  currentTask: 'Current Task',
  phaseExecute: 'Execute',
  phaseReview: 'Review',
  afterDoneHandoff: (name: string) => `After completion, hand off to ${name}`,
  afterDoneNotify: (name: string) => `After completion, notify ${name}`,
  reworkCount: (round: number, max: number) => `Rework round ${round} / ${max}`,
  supplementSaved: 'Requirement saved · continues after current phase',
  viewSnapshot: 'View snapshot ↗',
  verifyAndRetry: 'Verify & retry',
  stopTask: 'Stop task',
  localFolderLabel: 'Local folder',
  localFolderOptional: 'Local folder (optional)',
  projectNameLabel: 'Project name',
  cancel: 'Cancel',
  save: 'Save',
  saving: 'Saving…',
  createProject: 'Create project',
  appearance: 'Appearance',
  themeSystem: 'System',
  themeLight: 'Light',
  themeDark: 'Dark',
  language: 'Language',
  connectPhone: 'Pair phone',
  connectorIntro:
    'Agents run on your own machine. Once connected and authorized, room members can dispatch tasks in this project.',
  connectorInstructions:
    'Save this config to .local/remote-connector.json on your machine, update the absolute project path and CLI profile, then run npm run connector. Tokens expire in 30 days—keep them on your machine only.',
  copyConnectorConfig: 'Copy connector config',
  agentNameAria: 'Agent name',
  createConnectorToken: 'Create connector token',
  myRoomGrants: 'My Agent Grants in This Room',
  revokeRoomGrant: 'Revoke room access',
  allowRoomGrant: 'Allow in this room',
  pairDesc:
    'Scan with your phone camera to open in browser. LAN URLs require the same Wi-Fi; mobile data requires an externally reachable URL or private network. Valid once within 10 minutes and logs in as your identity.',
  inviteDesc:
    'Invite links are valid once within 1 hour. Collaborators can view and work on authorized tasks in this room.',
  qrAlt: 'Scan to join room on phone',
  inviteLinkLabel: 'Invite link',
  joinLinkAria: 'Join link',
  copyInviteLink: 'Copy invite link',
  collaboratorNamePlaceholder: 'Collaborator name',
  collaboratorNameAria: 'Collaborator name',
  createInvite: 'Create invite',
};

const zh: typeof en = {
  brandName: '圆桌',
  brandMark: '圆',
  you: '你',
  memberFallback: '成员',
  nativeCli: '原生 CLI',
  defaultMachineName: '我的机器',
  defaultClaudeName: '我的 Claude',
  stateLabels: {
    queued: '等待执行',
    implementing: '正在执行',
    reviewing: '独立评审',
    done: '已完成',
    needs_human: '需要你处理',
    cancelled: '已停止',
  },
  activityTitles: {
    offline: '执行端心跳已中断',
    disabled: '房间调用已停用',
    online: '执行端在线',
  },
  runProgress: {
    review: '独立评审',
    notify: '通知接力',
    handoff: '接力执行',
    execute: '正在执行',
    fallback: '工作中',
    reworkRound: (round: number) => `第 ${round} 轮返工`,
    elapsed: ' · 已用 ',
    latestProgress: '最新进度',
  },
  agentMessage: {
    copied: '已复制',
    copyManually: '请选中文本手动复制',
    code: '代码',
    copyCode: '复制代码',
    copyReply: '复制回复',
  },
  projects: {
    heading: '项目',
    searchProjects: '搜索项目',
    newProject: '新建项目',
    searchProjectName: '搜索项目名称',
    noMatches: '没有匹配的项目',
    noProjects: '暂无项目',
    archived: '已归档',
  },
  ui: {
    closeDialog: '关闭对话框',
    menuAria: (name: string) => `${name} 项目菜单`,
    menuTitle: '项目菜单',
    menu: {
      folder: '项目目录…',
      rename: '重命名…',
      pin: '置顶',
      unpin: '取消置顶',
      invite: '邀请成员…',
      agents: '管理 Agent…',
      archive: '归档项目',
      restore: '恢复项目',
    },
  },
  composer: {
    attachmentLimit: '每条消息最多 4 个附件，单个 4 MiB，合计 10 MiB',
    attachmentReadFailed: '附件读取失败',
    selectAgent: '选择要提及的 Agent',
    inputAria: '任务或消息',
    placeholder: '输入消息…',
    dispatchPreviewAria: '派发预览',
    previewReview: (exec: string, rev: string) =>
      `@${exec} 执行 → @${rev} 评审`,
    previewRelay: (exec: string, rec: string, handoff: boolean) =>
      `@${exec} 执行后${handoff ? '交给' : '通知'} @${rec}`,
    previewBroadcast: (handles: string[]) =>
      `${handles.map((h) => '@' + h).join('、')} 分别执行`,
    removeAttachment: (name: string) => '移除 ' + name,
    selectAttachments: '选择附件',
    addAttachment: '添加附件',
    mentionAgent: '提及 Agent',
    sendShortcut: 'Ctrl / ⌘ + Enter',
    sendTitle: 'Ctrl 或 ⌘ + Enter 发送',
    sending: '发送中',
    send: '发送',
  },
  connectFailed: '暂时无法连接圆桌',
  badResponse: '服务响应异常',
  requestFailed: '请求失败',
  noAccessibleProjects: '没有可访问的项目',
  reconnecting: '暂时无法连接圆桌，正在重试…',
  retryConfirm: '请先核对上一次执行是否已产生文件修改。确认要新建一次执行吗？',
  artifactTitle: '交付物快照',
  snapshotNotes: '\n\n快照说明：\n',
  connectAgentTitle: '接入我的 Agent',
  pairPhoneTitle: '手机扫码连接',
  newProjectTitle: '新建项目',
  renameProjectTitle: '重命名项目',
  inviteMemberTitle: '邀请成员',
  manageAgentsTitle: '管理 Agent',
  projectFolderTitle: '项目目录',
  joinProject: '加入项目',
  inviteTokenLabel: '邀请凭据',
  inviteTokenPlaceholder: '粘贴邀请凭据',
  joinWorkspace: '加入圆桌',
  loading: '加载中…',
  retry: '重试',
  supplementTitle: '补充要求',
  supplementAria: '补充要求',
  closeNav: '关闭项目导航',
  inviteMember: '邀请成员',
  settings: '设置',
  projectNav: '项目导航',
  projectDetails: '项目详情',
  closeDetails: '关闭项目详情',
  noMessages: '暂无消息',
  taskUpdated: '任务状态已更新',
  prevReviewEnded: '上一版本评审已结束。',
  reviewPassed: '评审通过。',
  reviewNeedsHuman: '评审需要人工核对。',
  copyReply: '复制回复',
  sessionRenewed: '已为该 Agent 开启新会话',
  assignedTo: (agent: string, rev?: string) =>
    rev ? `交给 ${agent} · ${rev} 独立评审` : `交给 ${agent}`,
  previousVersion: '上一任务版本',
  viewDiff: '查看改动',
  viewTask: '查看关联任务',
  viewActiveTask: '查看进行中任务',
  agentsTask: (agent: string) => `${agent} 的任务`,
  tabPreview: '预览',
  tabRoom: '房间',
  activeTasks: '进行中任务',
  noActiveTasks: '当前无进行中任务',
  filesHeading: '项目文件',
  recentHeading: '房间近期文件与改动',
  backToFiles: '文件',
  previewEmpty: '点击文件、附件或改动在此预览',
  folderUnavailable: '当前房间未绑定可浏览的本机目录',
  rawSource: '源码',
  renderedView: '渲染',
  openNewTab: '新标签打开',
  download: '下载',
  previewButton: '预览',
  pdfHint: '若当前设备不支持内嵌 PDF，请点击上方打开或下载。',
  untrackedFiles: '新增文件',
  noDiffChanges: '未记录代码 diff 改动',
  copyDiff: '复制改动',
  copyCode: '复制',
  parentFolder: '上级目录',
  emptyFolder: '目录为空',
  fileTooLargeToPreview: '文件过大，暂不支持内嵌预览',
  binaryNotSupported: '二进制文件不支持文本预览',
  streamInterrupted: '实时连接中断，正在重连…',
  projectArchived: '项目已归档',
  restoreProject: '恢复项目',
  roomMembersAria: '房间成员',
  members: '成员',
  resetSessionConfirm: (name: string) => `重置 ${name} 在当前项目的执行会话？`,
  resetSession: '重置会话',
  tasks: '任务',
  noTasks: '暂无任务',
  currentTask: '当前任务',
  phaseExecute: '执行',
  phaseReview: '评审',
  afterDoneHandoff: (name: string) => `完成后交给 ${name}`,
  afterDoneNotify: (name: string) => `完成后通知 ${name}`,
  reworkCount: (round: number, max: number) => `返工 ${round} / ${max} 轮`,
  supplementSaved: '补充已保存 · 当前阶段结束后继续',
  viewSnapshot: '查看结果快照 ↗',
  verifyAndRetry: '核对后重试',
  stopTask: '停止任务',
  localFolderLabel: '本机工作目录',
  localFolderOptional: '本机工作目录（可选）',
  projectNameLabel: '项目名称',
  cancel: '取消',
  save: '保存',
  saving: '保存中…',
  createProject: '创建项目',
  appearance: '外观',
  themeSystem: '跟随系统',
  themeLight: '浅色',
  themeDark: '深色',
  language: '语言',
  connectPhone: '连接手机',
  connectorIntro:
    'Agent 在你自己的机器运行。接入并授权后，房间成员可派发当前项目的任务。',
  connectorInstructions:
    '将配置保存到本机 .local/remote-connector.json，修改项目绝对路径和 CLI 配置，再运行 npm run connector。凭据有效期 30 天，请仅在本人机器保存。',
  copyConnectorConfig: '复制连接器配置',
  agentNameAria: 'Agent 名字',
  createConnectorToken: '创建我的连接器凭据',
  myRoomGrants: '我在此房间的 Agent 授权',
  revokeRoomGrant: '撤销房间调用权限',
  allowRoomGrant: '允许房间调用',
  pairDesc:
    '用自己的手机扫码，在浏览器打开。局域网地址需要连同一 Wi-Fi，在外使用移动数据时需要可从外网访问的地址或已连接的专用网络。链接十分钟内有效，仅可使用一次，扫码后将以你的身份进入房间。',
  inviteDesc:
    '邀请链接一小时内有效，仅可使用一次。协作者加入后可以查看并推进房间里已授权的工作。',
  qrAlt: '手机扫描加入房间',
  inviteLinkLabel: '邀请链接',
  joinLinkAria: '加入链接',
  copyInviteLink: '复制邀请链接',
  collaboratorNamePlaceholder: '协作者的名字',
  collaboratorNameAria: '协作者名字',
  createInvite: '创建邀请',
};

export function dict(locale: Locale) {
  return locale === 'zh' ? zh : en;
}
