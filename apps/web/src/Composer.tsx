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
  maxAttachments,
} from '../../../packages/contracts/index.ts';
import type { FileInput } from '../../../packages/contracts/index.ts';
import { requestId } from './browser.ts';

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
};
export function Composer({
  agents,
  members,
  draftKey,
  seed,
  onSend,
  onError,
}: Props) {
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
  const input = useRef<HTMLTextAreaElement>(null),
    intent = useRef<{ text: string; key: string } | null>(
      saved().intent || null,
    );
  const [files, setFiles] = useState<File[]>([]),
    picker = useRef<HTMLInputElement>(null);
  function changeFiles(next: File[]) {
    if (
      next.length > maxAttachments ||
      next.reduce((sum, file) => sum + file.size, 0) > maxAttachmentBytes
    ) {
      onError('每条消息最多 4 个附件，合计 4 MiB');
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
              reader.onerror = () => reject(new Error('附件读取失败'));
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
    <div className="composer">
      <div className="mention-anchor">
        {menuOpen && (
          <div
            className="mention-menu"
            role="listbox"
            id="agent-mentions"
            aria-label="选择要提及的 Agent"
          >
            {candidates.map((a, index) => (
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
                        (members.find((m) => m.id === a.owner_id)?.name ||
                          '成员')}
                  </small>
                </span>
                <span className="mention-return">↵</span>
              </button>
            ))}
          </div>
        )}
        <textarea
          dir="auto"
          ref={input}
          aria-label="任务或消息"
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
            const pasted = Array.from(e.clipboardData.files);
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
          placeholder="输入消息…"
        />
      </div>
      {plan.error && (
        <div className="dispatch-preview invalid" role="alert">
          {plan.error}
        </div>
      )}
      {!plan.error && (reviewer || recipient || executors.length > 1) && (
        <div className="dispatch-preview" aria-label="派发预览">
          {reviewer
            ? `@${executors[0].handle} 执行 → @${reviewer.handle} 评审`
            : recipient
              ? `@${executors[0].handle} 执行后${plan.handoff ? '交给' : '通知'} @${recipient.handle}`
              : `${executors.map((a) => '@' + a.handle).join('、')} 分别执行`}
        </div>
      )}
      {!!files.length && (
        <div className="attached-files">
          {files.map((f, i) => (
            <button
              key={i}
              disabled={sending}
              onClick={() => changeFiles(files.filter((_, j) => i !== j))}
              aria-label={'移除 ' + f.name}
            >
              {f.name} ×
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
          aria-label="选择附件"
          onChange={(e) => {
            changeFiles([...files, ...Array.from(e.target.files || [])]);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          className="attach-button"
          title="添加附件"
          aria-label="添加附件"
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
          aria-label="提及 Agent"
          onClick={addMention}
          disabled={sending}
        >
          @
        </button>
        <kbd className="send-shortcut">Ctrl / ⌘ + Enter</kbd>
        <button
          className="send-button"
          title="Ctrl 或 ⌘ + Enter 发送"
          aria-keyshortcuts="Control+Enter Meta+Enter"
          disabled={sending || (!text.trim() && !files.length) || !!plan.error}
          onClick={send}
        >
          {sending ? '发送中' : '发送'} <span>↑</span>
        </button>
      </div>
    </div>
  );
}
