import React, { memo, useState } from 'react';
import Markdown, { RuleType } from 'markdown-to-jsx/react';
import type { MarkdownToJSX } from 'markdown-to-jsx/react';
import { copyText } from './browser.ts';

export function CopyTextButton({
  text,
  label,
}: {
  text: string;
  label: string;
}) {
  const [feedback, setFeedback] = useState('');
  return (
    <span className="copy-action">
      <span role="status">{feedback}</span>
      <button
        type="button"
        onClick={async () => {
          try {
            await copyText(text);
            setFeedback('已复制');
          } catch {
            setFeedback('请选中文本手动复制');
          }
        }}
      >
        {label}
      </button>
    </span>
  );
}

function CodeBlock({ text, language }: { text: string; language?: string }) {
  return (
    <div className="code-block">
      <div className="code-toolbar">
        <span>{language || '代码'}</span>
        <CopyTextButton text={text} label="复制代码" />
      </div>
      <pre dir="ltr" tabIndex={0}>
        <code>{text}</code>
      </pre>
    </div>
  );
}

const options: Partial<MarkdownToJSX.Options> = {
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
        <CodeBlock key={state.key} text={node.text} language={node.lang} />
      );
    if (node.type === RuleType.image) return node.alt || null;
    return next();
  },
};

export const AgentMessage = memo(function AgentMessage({
  text,
}: {
  text: string;
}) {
  return (
    <Markdown className="agent-markdown" options={options}>
      {text}
    </Markdown>
  );
});
