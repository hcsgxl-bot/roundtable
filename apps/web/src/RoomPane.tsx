import React, { useEffect, useState } from 'react';
import { agentActivity } from './activity.ts';
import {
  dict,
  displayUserName,
  formatDuration,
  formatRateLimits,
  formatSessionStats,
  formatWeeklyLocal,
} from './i18n.ts';
import type { Locale } from './i18n.ts';
import { Icon } from './ui.tsx';

function ElapsedClock({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="run-elapsed">
      {formatDuration(Math.max(0, now - since))}
    </span>
  );
}

export function RoomPane({
  snapshot,
  locale,
  progress,
  canSupplement,
  nameOf,
  onInvite,
  onResetSession,
  onOpenDiff,
  onAction,
  onSupplement,
}: {
  snapshot: any;
  locale: Locale;
  progress: Map<string, string>;
  canSupplement: (task: any) => boolean;
  nameOf: (s: any, id: string, locale: Locale) => string;
  onInvite: () => void;
  onResetSession: (agent: any) => void;
  onOpenDiff: (artifactId: string) => void;
  onAction: (task: any, kind: string) => void;
  onSupplement: (task: any) => void;
}) {
  const s = snapshot;
  const t = dict(locale);
  const activeTasks = s.tasks.filter((item: any) =>
    ['queued', 'implementing', 'reviewing', 'needs_human'].includes(item.state),
  );
  return (
    <div className="room-pane">
      <section className="agent-monitor" aria-label={t.roomMembersAria}>
        <div className="section-heading">
          <h3>{t.members}</h3>
          {s.role === 'owner' && !s.room.archived && (
            <button
              className="icon-button"
              aria-label={t.inviteMember}
              title={t.inviteMember}
              onClick={onInvite}
            >
              <Icon name="plus" />
            </button>
          )}
        </div>
        {s.members.map((m: any) => {
          const mName = displayUserName(m, locale);
          return (
            <div className="agent-activity" key={m.id}>
              <span className="avatar human">{mName[0]}</span>
              <div>
                <strong>
                  {mName}
                  {m.id === s.me.id && mName !== t.you ? ` · ${t.you}` : ''}
                </strong>
              </div>
            </div>
          );
        })}
        {s.agents.map((a: any) => {
          const activity = agentActivity(
            a,
            s.agent_activity || s.runs,
            Date.now(),
            locale,
          );
          const usageInfo = s.agent_usage?.find(
            (u: any) => u.agent_id === a.id,
          );
          const sessionStat = usageInfo?.session
            ? formatSessionStats(usageInfo.session, locale)
            : null;
          const rateInfo = usageInfo?.rateLimits?.windows?.length
            ? formatRateLimits(usageInfo.rateLimits, locale)
            : null;
          const weeklyText = usageInfo?.weekly
            ? formatWeeklyLocal(usageInfo.weekly, locale)
            : '';
          return (
            <div className="agent-card" key={a.id}>
              <div className="agent-activity">
                <span className={'avatar ' + a.provider}>
                  {a.provider === 'claude' ? '✳' : '⌘'}
                </span>
                <div>
                  <strong>{a.name}</strong>
                  <small>{a.model || t.nativeCli}</small>
                </div>
                {a.owner_id === s.me.id && !s.room.archived && (
                  <button
                    className="thread-link"
                    onClick={() => onResetSession(a)}
                  >
                    {t.resetSession}
                  </button>
                )}
                <span
                  className={'activity-state ' + activity.kind}
                  title={
                    activity.kind === 'offline'
                      ? t.activityTitles.offline
                      : activity.kind === 'disabled'
                        ? t.activityTitles.disabled
                        : t.activityTitles.online
                  }
                >
                  <i />
                  {activity.label}
                </span>
              </div>
              {(sessionStat || rateInfo || weeklyText) && (
                <div className="agent-metrics">
                  {sessionStat && (
                    <div title={sessionStat.title}>{sessionStat.text}</div>
                  )}
                  {(rateInfo || weeklyText) && (
                    <div title={rateInfo?.title}>
                      {[rateInfo?.text, weeklyText].filter(Boolean).join(' · ')}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </section>
      <section className="active-tasks-section" aria-label={t.activeTasks}>
        <div className="section-heading">
          <h3>{t.activeTasks}</h3>
        </div>
        {!activeTasks.length ? (
          <div className="no-tasks">{t.noActiveTasks}</div>
        ) : (
          <div className="active-task-list">
            {activeTasks.map((task: any) => {
              const runningRun = s.runs.find(
                (r: any) => r.task_id === task.id && r.state === 'running',
              );
              const startedEvent = runningRun
                ? [...s.events]
                    .reverse()
                    .find(
                      (e: any) =>
                        e.type === 'run.started' && e.run_id === runningRun.id,
                    )
                : undefined;
              const since =
                startedEvent?.created_at ||
                runningRun?.created_at ||
                task.created_at;
              const latestText = runningRun ? progress.get(runningRun.id) : '';
              return (
                <div className="active-task-card" key={task.id}>
                  <div className="active-task-head">
                    <span className={'task-state ' + task.state}>
                      {t.stateLabels[task.state]}
                    </span>
                    {['implementing', 'reviewing'].includes(task.state) && (
                      <ElapsedClock since={since} />
                    )}
                  </div>
                  <p className="active-task-prompt">{task.prompt}</p>
                  <small className="active-task-route">
                    {nameOf(s, task.agent_id, locale)}
                    {task.reviewer_id
                      ? ` → ${nameOf(s, task.reviewer_id, locale)}`
                      : task.notify_id
                        ? ` → ${nameOf(s, task.notify_id, locale)}`
                        : ''}
                  </small>
                  {task.reviewer_id && (
                    <div className="steps">
                      {[
                        ['execute', t.phaseExecute],
                        ['review', t.phaseReview],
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
                  {latestText && (
                    <p className="round active-task-progress">{latestText}</p>
                  )}
                  {task.round > 0 && (
                    <p className="round">
                      {t.reworkCount(task.round, task.max_rounds)}
                    </p>
                  )}
                  {task.pending_supplement ? (
                    <p className="round">{t.supplementSaved}</p>
                  ) : null}
                  <div className="active-task-actions">
                    {task.artifact_id && (
                      <button
                        className="secondary full"
                        onClick={() => onOpenDiff(task.artifact_id)}
                      >
                        {t.viewDiff} ↗
                      </button>
                    )}
                    {task.state === 'needs_human' && (
                      <button
                        className="secondary full"
                        onClick={() => onAction(task, 'retry')}
                      >
                        {t.verifyAndRetry}
                      </button>
                    )}
                    {canSupplement(task) && (
                      <button
                        className="secondary full"
                        onClick={() => onSupplement(task)}
                      >
                        {t.supplementTitle}
                      </button>
                    )}
                    <button
                      className="stop full"
                      onClick={() => onAction(task, 'stop')}
                    >
                      {t.stopTask}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
