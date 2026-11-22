import React, { useEffect, useState } from 'react';

export function RunProgress({
  startedAt,
  phase,
  round,
  latest,
}: {
  startedAt: number;
  phase: string;
  round: number;
  latest?: string;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const labels = {
    review: '独立评审',
    notify: '通知接力',
    handoff: '接力执行',
    execute: '正在执行',
  };
  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
  return (
    <>
      <div>
        {phase === 'execute' && round > 0
          ? `第 ${round} 轮返工`
          : labels[phase] || '工作中'}
        <span className="run-elapsed">
          {' · 已用 '}
          {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
        </span>
      </div>
      {latest && (
        <details className="latest-progress">
          <summary>最新进度</summary>
          <div>{latest}</div>
        </details>
      )}
    </>
  );
}
