import React, { memo, useMemo, useState } from 'react';
import Markdown, { RuleType } from 'markdown-to-jsx/react';
import type { MarkdownToJSX } from 'markdown-to-jsx/react';
import { copyText } from './browser.ts';
import { dict } from './i18n.ts';
import type { Locale } from './i18n.ts';

export function CopyTextButton({
  text,
  label,
  locale = 'en',
}: {
  text: string;
  label: string;
  locale?: Locale;
}) {
  const [feedback, setFeedback] = useState('');
  const t = dict(locale).agentMessage;
  return (
    <span className="copy-action">
      <span role="status">{feedback}</span>
      <button
        type="button"
        onClick={async () => {
          try {
            await copyText(text);
            setFeedback(t.copied);
          } catch {
            setFeedback(t.copyManually);
          }
        }}
      >
        {label}
      </button>
    </span>
  );
}

function CodeBlock({
  text,
  language,
  locale = 'en',
}: {
  text: string;
  language?: string;
  locale?: Locale;
}) {
  const t = dict(locale).agentMessage;
  return (
    <div className="code-block">
      <div className="code-toolbar">
        <span>{language || t.code}</span>
        <CopyTextButton text={text} label={t.copyCode} locale={locale} />
      </div>
      <pre dir="ltr" tabIndex={0}>
        <code>{text}</code>
      </pre>
    </div>
  );
}

export const AgentMessage = memo(function AgentMessage({
  text,
  locale = 'en',
}: {
  text: string;
  locale?: Locale;
}) {
  const options = useMemo<Partial<MarkdownToJSX.Options>>(
    () => ({
      disableParsingRawHTML: true,
      enforceAtxHeadings: true,
      preserveFrontmatter: true,
      forceBlock: true,
      // Message images use room attachments. Only permit explicit web links.
      sanitizer: (value) => {
        try {
          const url = new URL(value);
          return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
        } catch {
          return null;
        }
      },
      overrides: { a: { props: { target: '_blank', rel: 'noreferrer' } } },
      renderRule(next, node, _children, state) {
        if (node.type === RuleType.codeBlock)
          return (
            <CodeBlock
              key={state.key}
              text={node.text}
              language={node.lang}
              locale={locale}
            />
          );
        if (node.type === RuleType.image) return node.alt || null;
        return next();
      },
    }),
    [locale],
  );
  return (
    <Markdown className="agent-markdown" options={options}>
      {text}
    </Markdown>
  );
});
