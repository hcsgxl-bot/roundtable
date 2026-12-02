import React, { useEffect, useMemo, useState } from 'react';
import { AgentMessage, CopyTextButton } from './AgentMessage.tsx';
import { dict } from './i18n.ts';
import type { Locale } from './i18n.ts';
import { Icon } from './ui.tsx';

export type PreviewItem =
  | {
      kind: 'markdown';
      title: string;
      subtitle?: string;
      content: string;
      downloadUrl?: string;
    }
  | {
      kind: 'code';
      title: string;
      subtitle?: string;
      language?: string;
      content: string;
      downloadUrl?: string;
    }
  | {
      kind: 'diff';
      title: string;
      sha: string;
      summary: string;
      warnings: string[];
      patch: string;
      files: { path: string; content: string }[];
    }
  | {
      kind: 'image';
      title: string;
      subtitle?: string;
      url: string;
      downloadUrl?: string;
    }
  | {
      kind: 'pdf';
      title: string;
      subtitle?: string;
      url: string;
      downloadUrl?: string;
    };

type FileEntry = {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  size: number;
  previewable: 'markdown' | 'code' | 'image' | 'pdf' | null;
};

const TEXT_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'css',
  'html',
  'yml',
  'yaml',
  'toml',
  'py',
  'sh',
  'bash',
  'sql',
  'txt',
  'diff',
  'patch',
  'log',
  'xml',
  'csv',
  'go',
  'rs',
  'java',
  'c',
  'h',
  'cpp',
  'rb',
  'php',
  'ini',
  'conf',
]);

export function clientPreviewKind(name: string, mime?: string) {
  if (mime?.startsWith('image/')) return { kind: 'image' as const };
  if (mime === 'application/pdf') return { kind: 'pdf' as const };
  const base = name.split('/').pop()?.toLowerCase() || '';
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1) : '';
  if (ext === 'md' || ext === 'mdx')
    return { kind: 'markdown' as const, language: 'markdown' };
  if (ext === 'pdf') return { kind: 'pdf' as const };
  if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext))
    return { kind: 'image' as const };
  if (
    TEXT_EXTENSIONS.has(ext) ||
    ['dockerfile', 'makefile', 'license', 'notice'].includes(base)
  )
    return { kind: 'code' as const, language: ext || 'text' };
  return { kind: null };
}

function formatBytes(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024)
    return `${(size / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function parentDir(dir: string) {
  const parts = dir.split('/').filter(Boolean);
  parts.pop();
  return parts.join('/');
}

function CodeLines({ content }: { content: string }) {
  const lines = content.replaceAll('\r\n', '\n').split('\n');
  return (
    <div className="preview-code" dir="ltr" tabIndex={0}>
      {lines.map((line, i) => (
        <div className="code-line" key={i}>
          <span className="code-line-num" aria-hidden="true">
            {i + 1}
          </span>
          <span className="code-line-text">{line || ' '}</span>
        </div>
      ))}
    </div>
  );
}

function DiffLines({ patch }: { patch: string }) {
  const lines = patch.replaceAll('\r\n', '\n').split('\n');
  return (
    <div className="diff-view" dir="ltr" tabIndex={0}>
      {lines.map((line, i) => {
        const cls =
          line.startsWith('diff --git ') ||
          line.startsWith('index ') ||
          line.startsWith('--- ') ||
          line.startsWith('+++ ')
            ? 'meta'
            : line.startsWith('@@')
              ? 'hunk'
              : line.startsWith('+')
                ? 'add'
                : line.startsWith('-')
                  ? 'del'
                  : '';
        return (
          <div className={'diff-line ' + cls} key={i}>
            {line || ' '}
          </div>
        );
      })}
    </div>
  );
}

export function PreviewPane({
  roomId,
  refreshKey,
  active,
  events,
  item,
  loading,
  error,
  locale,
  onClear,
  onOpenProjectFile,
  onOpenArtifact,
  onOpenAttachment,
}: {
  roomId: string;
  refreshKey: number;
  active: boolean;
  events: any[];
  item: PreviewItem | null;
  loading: boolean;
  error: string;
  locale: Locale;
  onClear: () => void;
  onOpenProjectFile: (path: string) => void;
  onOpenArtifact: (id: string) => void;
  onOpenAttachment: (file: { id: string; name: string; mime: string }) => void;
}) {
  const t = dict(locale);
  const [raw, setRaw] = useState(false);
  const [dir, setDir] = useState('');
  const [browser, setBrowser] = useState<{
    available: boolean;
    entries: FileEntry[];
    loading: boolean;
    error: string;
  }>({ available: true, entries: [], loading: false, error: '' });

  useEffect(() => {
    setRaw(false);
  }, [item]);

  useEffect(() => {
    setDir('');
  }, [roomId]);

  useEffect(() => {
    if (!active || item) return;
    let cancelled = false;
    setBrowser((prev) => ({ ...prev, loading: true, error: '' }));
    fetch(
      `/api/rooms/${encodeURIComponent(roomId)}/files?dir=${encodeURIComponent(dir)}`,
    )
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || t.requestFailed);
        return body;
      })
      .then((data) => {
        if (cancelled) return;
        setBrowser({
          available: !!data.available,
          entries: Array.isArray(data.entries) ? data.entries : [],
          loading: false,
          error: '',
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setBrowser((prev) => ({
          ...prev,
          loading: false,
          error: (err as Error).message,
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [active, item, roomId, dir, refreshKey]);

  const recentItems = useMemo(() => {
    const list: (
      | { kind: 'diff'; key: string; label: string; id: string }
      | {
          kind: 'attachment';
          key: string;
          label: string;
          file: { id: string; name: string; mime: string };
        }
    )[] = [];
    const seen = new Set<string>();
    for (let i = events.length - 1; i >= 0 && list.length < 12; i--) {
      const e = events[i];
      if (
        e.type === 'run.completed' &&
        e.payload?.artifact_id &&
        e.payload?.artifact_kind === 'patch'
      ) {
        const key = `diff:${e.payload.artifact_id}`;
        if (!seen.has(key)) {
          seen.add(key);
          list.push({
            kind: 'diff',
            key,
            label: t.viewDiff,
            id: e.payload.artifact_id,
          });
        }
      }
      for (const f of e.payload?.attachments || []) {
        if (!clientPreviewKind(f.name, f.mime).kind) continue;
        const key = `att:${f.id}`;
        if (!seen.has(key)) {
          seen.add(key);
          list.push({ kind: 'attachment', key, label: f.name, file: f });
        }
      }
    }
    return list;
  }, [events, t.viewDiff]);

  if (loading) {
    return (
      <div className="preview-pane">
        <div className="preview-toolbar">
          <button type="button" className="preview-back" onClick={onClear}>
            <Icon name="back" />
            <span>{t.backToFiles}</span>
          </button>
        </div>
        <div className="preview-status">{t.loading}</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="preview-pane">
        <div className="preview-toolbar">
          <button type="button" className="preview-back" onClick={onClear}>
            <Icon name="back" />
            <span>{t.backToFiles}</span>
          </button>
        </div>
        <div className="preview-status failure" role="alert">
          {error}
        </div>
      </div>
    );
  }

  if (item) {
    const subtitle =
      item.kind === 'diff'
        ? `SHA-256 · ${item.sha.slice(0, 12)}`
        : item.subtitle;
    return (
      <div className="preview-pane">
        <div className="preview-toolbar">
          <button type="button" className="preview-back" onClick={onClear}>
            <Icon name="back" />
            <span>{t.backToFiles}</span>
          </button>
          <div className="preview-title">
            <strong title={item.title}>{item.title}</strong>
            {subtitle && <small title={subtitle}>{subtitle}</small>}
          </div>
          <div className="preview-actions">
            {item.kind === 'markdown' && (
              <>
                <button
                  type="button"
                  className="preview-chip-btn"
                  onClick={() => setRaw(!raw)}
                >
                  {raw ? t.renderedView : t.rawSource}
                </button>
                <CopyTextButton
                  text={item.content}
                  label={t.copyCode}
                  locale={locale}
                />
              </>
            )}
            {item.kind === 'code' && (
              <CopyTextButton
                text={item.content}
                label={t.copyCode}
                locale={locale}
              />
            )}
            {item.kind === 'diff' && (
              <CopyTextButton
                text={item.patch || item.summary}
                label={t.copyDiff}
                locale={locale}
              />
            )}
            {(item.kind === 'image' || item.kind === 'pdf') && (
              <>
                <a
                  className="preview-action-link"
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  title={t.openNewTab}
                >
                  <Icon name="external" />
                  <span>{t.openNewTab}</span>
                </a>
                <a
                  className="preview-action-link"
                  href={item.downloadUrl || item.url}
                  download={item.title}
                  title={t.download}
                >
                  <Icon name="download" />
                  <span>{t.download}</span>
                </a>
              </>
            )}
          </div>
        </div>
        <div className="preview-body">
          {item.kind === 'markdown' &&
            (raw ? (
              <CodeLines content={item.content} />
            ) : (
              <div className="preview-markdown">
                <AgentMessage text={item.content} locale={locale} />
              </div>
            ))}
          {item.kind === 'code' && <CodeLines content={item.content} />}
          {item.kind === 'diff' && (
            <div className="diff-container">
              {item.summary && (
                <div className="diff-summary">
                  <AgentMessage text={item.summary} locale={locale} />
                </div>
              )}
              {item.warnings.length > 0 && (
                <ul className="diff-warnings">
                  {item.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              )}
              {item.patch.trim() ? (
                <DiffLines patch={item.patch} />
              ) : (
                !item.files.length && (
                  <p className="muted preview-note">{t.noDiffChanges}</p>
                )
              )}
              {item.files.length > 0 && (
                <div className="diff-files">
                  <h4>{t.untrackedFiles}</h4>
                  {item.files.map((f) => (
                    <div className="diff-file-card" key={f.path}>
                      <div className="diff-file-head">{f.path}</div>
                      <CodeLines content={f.content} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {item.kind === 'image' && (
            <div className="preview-image-frame">
              <img src={item.url} alt={item.title} />
            </div>
          )}
          {item.kind === 'pdf' && (
            <div className="preview-pdf-wrap">
              <iframe className="pdf-frame" src={item.url} title={item.title} />
              <p className="pdf-hint">{t.pdfHint}</p>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="preview-pane">
      <div className="file-browser">
        <div className="section-heading">
          <h3>{t.filesHeading}</h3>
          {dir && (
            <span className="file-breadcrumb" title={dir}>
              /{dir}
            </span>
          )}
        </div>
        {browser.error && (
          <p className="failure preview-note" role="alert">
            {browser.error}
          </p>
        )}
        {!browser.available ? (
          <p className="no-tasks">{t.folderUnavailable}</p>
        ) : browser.loading && !browser.entries.length ? (
          <p className="no-tasks">{t.loading}</p>
        ) : (
          <div className="file-list">
            {dir && (
              <button
                type="button"
                className="file-row"
                onClick={() => setDir(parentDir(dir))}
              >
                <Icon name="back" />
                <span>..</span>
                <small>{t.parentFolder}</small>
              </button>
            )}
            {!browser.entries.length ? (
              <p className="no-tasks">{t.emptyFolder}</p>
            ) : (
              browser.entries.map((entry) => (
                <button
                  type="button"
                  key={entry.path}
                  className="file-row"
                  disabled={entry.kind === 'file' && !entry.previewable}
                  onClick={() => {
                    if (entry.kind === 'dir') setDir(entry.path);
                    else if (entry.previewable) onOpenProjectFile(entry.path);
                  }}
                >
                  <Icon name={entry.kind === 'dir' ? 'folder' : 'file'} />
                  <span>{entry.name}</span>
                  {entry.kind === 'file' && (
                    <small>{formatBytes(entry.size)}</small>
                  )}
                </button>
              ))
            )}
          </div>
        )}
      </div>
      {recentItems.length > 0 && (
        <div className="recent-preview-section">
          <div className="section-heading">
            <h3>{t.recentHeading}</h3>
          </div>
          <div className="file-list">
            {recentItems.map((entry) => (
              <button
                type="button"
                key={entry.key}
                className="file-row"
                onClick={() => {
                  if (entry.kind === 'diff') onOpenArtifact(entry.id);
                  else onOpenAttachment(entry.file);
                }}
              >
                <Icon name="eye" />
                <span>{entry.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {!browser.available && !recentItems.length && (
        <p className="muted preview-note">{t.previewEmpty}</p>
      )}
    </div>
  );
}
