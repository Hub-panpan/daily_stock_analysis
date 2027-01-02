import type React from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface ReportMarkdownBodyProps {
  content: string;
  className?: string;
  testId?: string;
}

// Market review tables prefix percentage changes with these emoji; shrink them so the
// colored circle does not dominate the cell text.
const TREND_MARKER_SPLIT_RE = /(🟢|🔴|⚪)/;
const TREND_MARKER_RE = /^(?:🟢|🔴|⚪)$/;

const renderTrendMarkers = (children: React.ReactNode): React.ReactNode => {
  if (typeof children === 'string') {
    const parts = children.split(TREND_MARKER_SPLIT_RE);
    if (parts.length === 1) {
      return children;
    }
    return parts.map((part, index) =>
      TREND_MARKER_RE.test(part)
        ? <span key={`trend-${index}`} className="trend-marker">{part}</span>
        : part
    );
  }
  if (Array.isArray(children)) {
    return children.map(renderTrendMarkers);
  }
  return children;
};

// react-markdown passes an AST `node` prop that must not reach the DOM.
const withoutNode = <T extends { node?: unknown }>(props: T): Omit<T, 'node'> => {
  const rest = { ...props };
  delete rest.node;
  return rest;
};

const markdownComponents: Components = {
  p: (props) => <p {...withoutNode(props)}>{renderTrendMarkers(props.children)}</p>,
  li: (props) => <li {...withoutNode(props)}>{renderTrendMarkers(props.children)}</li>,
  td: (props) => <td {...withoutNode(props)}>{renderTrendMarkers(props.children)}</td>,
  th: (props) => <th {...withoutNode(props)}>{renderTrendMarkers(props.children)}</th>,
  strong: (props) => <strong {...withoutNode(props)}>{renderTrendMarkers(props.children)}</strong>,
};

export const ReportMarkdownBody: React.FC<ReportMarkdownBodyProps> = ({
  content,
  className = '',
  testId,
}) => (
  <div
    data-testid={testId}
    className={`home-markdown-prose prose prose-invert prose-sm max-w-none
      prose-headings:text-foreground prose-headings:font-semibold prose-headings:mt-4 prose-headings:mb-2
      prose-h1:text-xl
      prose-h2:text-lg
      prose-h3:text-base
      prose-p:leading-relaxed prose-p:mb-3 prose-p:last:mb-0
      prose-strong:text-foreground prose-strong:font-semibold
      prose-ul:my-2 prose-ol:my-2 prose-li:my-1
      prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded prose-code:before:content-none prose-code:after:content-none
      prose-pre:border
      prose-table:border-collapse
      prose-hr:my-4
      prose-a:no-underline hover:prose-a:underline
      prose-blockquote:text-secondary-text
      whitespace-pre-line break-words
      ${className}
    `}
  >
    <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
      {content}
    </Markdown>
  </div>
);
