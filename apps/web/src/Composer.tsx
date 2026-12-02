import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  agentHandles,
  dispatchPlan,
  mentionQuery,
  mentions,
} from '../../../packages/contracts/mentions.ts';
import type {
  MentionAgent,
  AgentHandle,
} from '../../../packages/contracts/mentions.ts';
import {
  maxAttachmentBytes,
  maxAttachmentFileBytes,
  maxAttachments,
} from '../../../packages/contracts/index.ts';
import type { FileInput } from '../../../packages/contracts/index.ts';
import { requestId } from './browser.ts';
import { dict, displayUserName } from './i18n.ts';
import type { Locale } from './i18n.ts';

function namedClipboardFile(file: File, index: number): File {
  if (file.name) return file;
  const ext = file.type.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
  return new File([file], `pasted-image-${index + 1}.${ext}`, {
    type: file.type,
  });
}

function collectTransferFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const result: File[] = [];
  const seen = new Set<string>();
  const add = (file: File | null, index: number) => {
    if (!file) return;
    const named = namedClipboardFile(file, index);
    const key = `${file.name}:${file.size}:${file.type}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(named);
  };
  Array.from(data.files || []).forEach(add);
  Array.from(data.items || [])
    .filter((item) => item.kind === 'file')
    .forEach((item, i) => add(item.getAsFile(), result.length + i));
  return result;
}

export function MentionText({
  text,
  agents,
}: {
  text: string;
  agents: MentionAgent[];
}) {
  const parts: React.ReactNode[] = [];
  let previous = 0;
  for (const match of mentions(text, agents)) {
    parts.push(text.slice(previous, match.start));
    parts.push(
      match.agent ? (
        <span key={match.start} className="message-mention">
          {text.slice(match.start, match.end)}
        </span>
      ) : (
        text.slice(match.start, match.end)
      ),
    );
    previous = match.end;
  }
  parts.push(text.slice(previous));
  return <>{parts}</>;
}

type Props = {
  agents: MentionAgent[];
  members: { id: string; name: string }[];
  draftKey: string;
  seed: { text: string; id: string } | null;
  onSend: (text: string, key: string, files: FileInput[]) => Promise<void>;
  onError: (message: string) => void;
  locale?: Locale;
};
export function Composer({
  agents,
  members,
  draftKey,
  seed,
  onSend,
  onError,
  locale = 'en',
}: Props) {
  const t = dict(locale).composer;
  const allT = dict(locale);
  function saved() {
    try {
      return JSON.parse(sessionStorage.getItem(draftKey) || '{}');
    } catch {
      return {};
    }
  }
  const [text, setText] = useState(() => String(saved().text || '')),
    [caret, setCaret] = useState(-1),
    [sending, setSending] = useState(false),
    [choice, setChoice] = useState(0),
    [dismissed, setDismissed] = useState('');
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null),
    dragDepth = useRef(0),
    intent = useRef<{ text: string; key: string } | null>(
      saved().intent || null,
    );
  const [files, setFiles] = useState<File[]>([]),
    [previews, setPreviews] = useState<string[]>([]),
    picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const urls = files.map((file) =>
      file.type.startsWith('image/') ? URL.createObjectURL(file) : '',
    );
    setPreviews(urls);
    return () => {
      for (const url of urls) if (url) URL.revokeObjectURL(url);
    };
  }, [files]);
  function changeFiles(next: File[]) {
    if (
      next.length > maxAttachments ||
      next.some((file) => file.size > maxAttachmentFileBytes) ||
      next.reduce((sum, file) => sum + file.size, 0) > maxAttachmentBytes
    ) {
      onError(t.attachmentLimit);
      return;
    }
    intent.current = null;
    setFiles(next);
  }
  const handles = useMemo(() => agentHandles(agents), [agents]),
    plan = useMemo(() => dispatchPlan(text, agents), [text, agents]),
    query = mentionQuery(text, caret),
    queryKey = `${text}:${caret}`;
  const executors = plan.targets.filter((a) => plan.executorIds.includes(a.id));
  const reviewer = plan.targets.find((a) => a.id === plan.reviewerId);
  const recipient = plan.targets.find((a) => a.id === plan.notifyId);
  const candidates =
    query && dismissed !== queryKey
      ? handles
          .filter(
            (a) =>
              a.active !== 0 &&
              [a.handle, a.name, a.provider, a.model || ''].some((value) =>
                value
                  .toLocaleLowerCase()
                  .includes(query.query.toLocaleLowerCase()),
              ),
          )
          .slice(0, 8)
      : [];
  const menuOpen = candidates.length > 0,
    selected = Math.min(choice, Math.max(0, candidates.length - 1));
  function persist(value: string) {
    try {
      sessionStorage.setItem(
        draftKey,
        JSON.stringify({
          text: value,
          intent: files.length ? null : intent.current,
        }),
      );
    } catch {}
  }
  function update(value: string) {
    if (intent.current?.text !== value.trim()) intent.current = null;
    setText(value);
    persist(value);
    setChoice(0);
    setDismissed('');
  }
  useEffect(() => {
    if (seed) {
      update(seed.text);
      setCaret(seed.text.length);
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.setSelectionRange(seed.text.length, seed.text.length);
      });
    }
  }, [seed?.id]);
  function choose(agent: AgentHandle) {
    if (!query) return;
    const value =
        text.slice(0, query.start) +
        '@' +
        agent.handle +
        ' ' +
        text.slice(query.end),
      position = query.start + agent.handle.length + 2;
    update(value);
    setCaret(position);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(position, position);
    });
  }
  function addMention() {
    const start = input.current?.selectionStart ?? text.length,
      end = input.current?.selectionEnd ?? start,
      prefix = start && !/\s/.test(text[start - 1]) ? ' @' : '@';
    const value = text.slice(0, start) + prefix + text.slice(end),
      position = start + prefix.length;
    update(value);
    setCaret(position);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(position, position);
    });
  }
  async function send() {
    if (sending || (!text.trim() && !files.length) || plan.error) return;
    const value = text.trim();
    intent.current =
      intent.current?.text === value
        ? intent.current
        : { text: value, key: requestId() };
    persist(text);
    setSending(true);
    try {
      const inputs = await Promise.all(
        files.map(
          (file) =>
            new Promise<FileInput>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () =>
                resolve({
                  name: file.name,
                  data: String(reader.result).split(',')[1],
                });
              reader.onerror = () => reject(new Error(t.attachmentReadFailed));
              reader.readAsDataURL(file);
            }),
        ),
      );
      await onSend(value, intent.current.key, inputs);
      setFiles([]);
      intent.current = null;
      setText('');
      persist('');
      setCaret(-1);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setSending(false);
      requestAnimationFrame(() => input.current?.focus());
    }
  }
  return (
    <div
      className={'composer' + (dragging ? ' dragging' : '')}
      onDragEnter={(e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        dragDepth.current++;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        const dropped = collectTransferFiles(e.dataTransfer);
        if (dropped.length) changeFiles([...files, ...dropped]);
      }}
    >
      <div className="mention-anchor">
        {menuOpen && (
          <div
            className="mention-menu"
            role="listbox"
            id="agent-mentions"
            aria-label={t.selectAgent}
          >
            {candidates.map((a, index) => {
              const owner = a.owner_id
                ? members.find((m) => m.id === a.owner_id)
                : undefined;
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={index === selected}
                  id={`mention-option-${index}`}
                  key={a.id}
                  className={index === selected ? 'active' : ''}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(a)}
                >
                  <span className={'avatar ' + a.provider}>
                    {a.provider === 'claude' ? '✳' : '⌘'}
                  </span>
                  <span>
                    <strong>@{a.handle}</strong>
                    <small>
                      {a.model || a.name}
                      {a.owner_id &&
                        ' · ' +
                          (owner
                            ? displayUserName(owner, locale)
                            : allT.memberFallback)}
                    </small>
                  </span>
                  <span className="mention-return">↵</span>
                </button>
              );
            })}
          </div>
        )}
        <textarea
          dir="auto"
          ref={input}
          aria-label={t.inputAria}
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? 'agent-mentions' : undefined}
          aria-activedescendant={
            menuOpen ? `mention-option-${selected}` : undefined
          }
          autoComplete="off"
          maxLength={20000}
          value={text}
          disabled={sending}
          onPaste={(e) => {
            const pasted = collectTransferFiles(e.clipboardData);
            if (pasted.length) {
              e.preventDefault();
              changeFiles([...files, ...pasted]);
            }
          }}
          onChange={(e) => {
            update(e.target.value);
            setCaret(e.target.selectionStart);
          }}
          onSelect={(e) => {
            const position =
              e.currentTarget.selectionStart === e.currentTarget.selectionEnd
                ? e.currentTarget.selectionStart
                : -1;
            if (position !== caret) {
              setCaret(position);
              setChoice(0);
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (menuOpen && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
              e.preventDefault();
              setChoice(
                (selected +
                  (e.key === 'ArrowDown' ? 1 : candidates.length - 1)) %
                  candidates.length,
              );
              return;
            }
            if (
              menuOpen &&
              ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) ||
                (e.key === 'Tab' && !e.shiftKey))
            ) {
              e.preventDefault();
              choose(candidates[selected]);
              return;
            }
            if (menuOpen && e.key === 'Escape') {
              e.preventDefault();
              setDismissed(queryKey);
              return;
            }
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              send();
            }
          }}
          placeholder={t.placeholder}
        />
      </div>
      {plan.error && (
        <div className="dispatch-preview invalid" role="alert">
          {plan.error}
        </div>
      )}
      {!plan.error && (reviewer || recipient || executors.length > 1) && (
        <div className="dispatch-preview" aria-label={t.dispatchPreviewAria}>
          {reviewer
            ? t.previewReview(executors[0].handle, reviewer.handle)
            : recipient
              ? t.previewRelay(
                  executors[0].handle,
                  recipient.handle,
                  !!plan.handoff,
                )
              : t.previewBroadcast(executors.map((a) => a.handle))}
        </div>
      )}
      {!!files.length && (
        <div className="attached-files">
          {files.map((f, i) => (
            <button
              key={`${f.name}-${i}`}
              type="button"
              className="attached-file-chip"
              disabled={sending}
              onClick={() => changeFiles(files.filter((_, j) => i !== j))}
              aria-label={t.removeAttachment(f.name)}
            >
              {previews[i] && (
                <img
                  className="attached-file-thumb"
                  src={previews[i]}
                  alt={f.name}
                />
              )}
              <span>{f.name}</span>
              <span aria-hidden="true">×</span>
            </button>
          ))}
        </div>
      )}
      <div className="composer-bottom">
        <input
          hidden
          ref={picker}
          type="file"
          multiple
          aria-label={t.selectAttachments}
          onChange={(e) => {
            changeFiles([...files, ...Array.from(e.target.files || [])]);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          className="attach-button"
          title={t.addAttachment}
          aria-label={t.addAttachment}
          disabled={sending}
          onClick={() => picker.current?.click()}
        >
          <svg
            width="19"
            height="19"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          >
            <path d="m8 13 7.5-7.5a3.2 3.2 0 0 1 4.5 4.5L10 20a5 5 0 0 1-7-7l10-10m3 6-8 8a1.8 1.8 0 0 1-2.5-2.5L14 6" />
          </svg>
        </button>
        <button
          type="button"
          className="mention-add"
          aria-label={t.mentionAgent}
          onClick={addMention}
          disabled={sending}
        >
          @
        </button>
        <kbd className="send-shortcut">{t.sendShortcut}</kbd>
        <button
          className="send-button"
          title={t.sendTitle}
          aria-keyshortcuts="Control+Enter Meta+Enter"
          disabled={sending || (!text.trim() && !files.length) || !!plan.error}
          onClick={send}
        >
          {sending ? t.sending : t.send} <span>↑</span>
        </button>
      </div>
    </div>
  );
}
