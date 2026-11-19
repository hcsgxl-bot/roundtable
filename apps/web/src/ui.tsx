import React, { useEffect, useRef } from 'react';

const paths: Record<string, React.ReactNode> = {
  plus: <path d="M12 5v14M5 12h14" />,
  folder: <path d="M3 7V5h6l2 2h10v13H3V7Z" />,
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 5 5" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </>
  ),
  panel: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M15 4v16" />
    </>
  ),
  menu: <path d="M4 6h16M4 12h16M4 18h16" />,
  close: <path d="m6 6 12 12M6 18 18 6" />,
  settings: (
    <>
      <path
        d="m10 3-1 3-3 1-3-1-1 4 3 2 1 3-1 3 4 2 2-2h3l2 2 4-2-1-3 1-3 3-2-1-4-3 1-3-1-1-3Z"
        transform="translate(1 0) scale(.9)"
      />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  chevron: <path d="m9 5 7 7-7 7" />,
  pin: <path d="m16 3 5 5-4 1-3 5-4 1-5 6 4-7-1-4 5-3 3-4Z" />,
};
export function Icon({ name }: { name: string }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  );
}

export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    el?.querySelector<HTMLElement>(
      'input:not([readonly]):not([type="checkbox"]), textarea',
    )?.focus();
    return () => el?.close();
  }, []);
  return (
    <dialog
      className="modal"
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            onClose();
        }
      }}
    >
      <header>
        <h2>{title}</h2>
        <button
          className="icon-button"
          aria-label="关闭对话框"
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </header>
      {children}
    </dialog>
  );
}

export function ProjectMenu({
  name,
  owner,
  localOwner,
  archived,
  pinned,
  onAction,
}: {
  name: string;
  owner: boolean;
  localOwner: boolean;
  archived: boolean;
  pinned: boolean;
  onAction: (action: string) => void;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  return (
    <details
      className="project-menu"
      ref={ref}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          ref.current?.removeAttribute('open');
          ref.current?.querySelector('summary')?.focus();
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node))
          ref.current?.removeAttribute('open');
      }}
    >
      <summary
        className="icon-button"
        aria-label={`${name} 项目菜单`}
        title="项目菜单"
      >
        <Icon name="more" />
      </summary>
      <div className="menu-surface">
        {(owner
          ? [
              'rename',
              ...(localOwner && !archived ? ['folder'] : []),
              'pin',
              'invite',
              'agents',
              'archive',
            ]
          : ['pin', 'agents']
        ).map((action) => (
          <button
            key={action}
            onClick={() => {
              ref.current?.removeAttribute('open');
              onAction(action);
            }}
          >
            {
              {
                folder: '项目目录…',
                rename: '重命名…',
                pin: pinned ? '取消置顶' : '置顶',
                invite: '邀请成员…',
                agents: '管理 Agent…',
                archive: archived ? '恢复项目' : '归档项目',
              }[action]
            }
          </button>
        ))}
      </div>
    </details>
  );
}
