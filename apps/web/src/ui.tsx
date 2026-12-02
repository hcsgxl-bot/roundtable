import React, { useEffect, useRef } from 'react';
import { dict } from './i18n.ts';
import type { Locale } from './i18n.ts';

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
  file: (
    <>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
      <path d="M14 2v6h6" />
    </>
  ),
  back: <path d="M19 12H5m6-6-6 6 6 6" />,
  download: <path d="M12 3v12m-5-5 5 5 5-5M5 20h14" />,
  external: (
    <path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
  ),
  eye: (
    <>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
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
  locale = 'en',
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  locale?: Locale;
}) {
  const t = dict(locale).ui;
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
          aria-label={t.closeDialog}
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
  locale = 'en',
}: {
  name: string;
  owner: boolean;
  localOwner: boolean;
  archived: boolean;
  pinned: boolean;
  onAction: (action: string) => void;
  locale?: Locale;
}) {
  const t = dict(locale).ui;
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
        aria-label={t.menuAria(name)}
        title={t.menuTitle}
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
            {action === 'pin'
              ? pinned
                ? t.menu.unpin
                : t.menu.pin
              : action === 'archive'
                ? archived
                  ? t.menu.restore
                  : t.menu.archive
                : t.menu[action]}
          </button>
        ))}
      </div>
    </details>
  );
}
