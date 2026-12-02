import React, { useEffect, useState } from 'react';
import { dict } from './i18n.ts';
import type { Locale } from './i18n.ts';

export function RunProgress({
  startedAt,
  phase,
  round,
  latest,
  locale = 'en',
}: {
  startedAt: number;
  phase: string;
  round: number;
  latest?: string;
  locale?: Locale;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const t = dict(locale).runProgress;
  const labels: Record<string, string> = {
    review: t.review,
    notify: t.notify,
    handoff: t.handoff,
    execute: t.execute,
  };
  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
  return (
    <>
      <div>
        {phase === 'execute' && round > 0
          ? t.reworkRound(round)
          : labels[phase] || t.fallback}
        <span className="run-elapsed">
          {t.elapsed}
          {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
        </span>
      </div>
      {latest && (
        <details className="latest-progress">
          <summary>{t.latestProgress}</summary>
          <div>{latest}</div>
        </details>
      )}
    </>
  );
}
