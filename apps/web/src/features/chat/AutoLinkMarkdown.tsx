import { Fragment, useMemo, useState, type MouseEvent } from 'react';
import { useAppStore, type HoverEntityKind } from '../../stores/appStore.js';
import {
  parseMarkdown,
  splitTextWithEntities,
  type EntityMatcher,
  type InlineToken,
  type MarkdownBlock,
  type MatchedEntity,
} from './markdown.js';
import { IconCheck, IconCopy } from './chatIcons.js';

export interface AutoLinkMarkdownProps {
  content: string;
  matcher?: EntityMatcher | null;
  className?: string;
}

function toHoverKind(kind: MatchedEntity['kind']): HoverEntityKind {
  if (kind === 'ascendancy') return 'passive';
  return kind;
}

function EntityChip({ match }: { match: MatchedEntity }) {
  const openHover = useAppStore((s) => s.openHover);

  function handleActivate(ev: MouseEvent<HTMLButtonElement>) {
    const rect = ev.currentTarget.getBoundingClientRect();
    openHover({
      kind: toHoverKind(match.kind),
      id: match.id,
      label: match.label,
      anchorRect: {
        top: rect.top,
        left: rect.left,
        width: rect.width,
        height: rect.height,
        right: rect.right,
        bottom: rect.bottom,
      },
      pinned: true,
    });
  }

  function handleMouseEnter(ev: MouseEvent<HTMLButtonElement>) {
    if (!ev.altKey) return;
    const rect = ev.currentTarget.getBoundingClientRect();
    openHover({
      kind: toHoverKind(match.kind),
      id: match.id,
      label: match.label,
      anchorRect: {
        top: rect.top,
        left: rect.left,
        width: rect.width,
        height: rect.height,
        right: rect.right,
        bottom: rect.bottom,
      },
      pinned: false,
    });
  }

  return (
    <button
      type="button"
      className={`p2f-entity-chip ${match.kind}`}
      title={match.label}
      onClick={handleActivate}
      onMouseEnter={handleMouseEnter}
    >
      {match.text}
    </button>
  );
}

function CodeBlock({ lang, value }: { lang: string; value: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable in restricted context
    }
  }

  return (
    <div className="p2f-md-codeblock">
      <div className="p2f-md-codehead">
        <span>{lang || 'text'}</span>
        <button
          type="button"
          className="p2f-conv-icon-btn"
          onClick={() => void handleCopy()}
          title="Copy code"
          aria-label="Copy code"
        >
          {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
        </button>
      </div>
      <pre>
        <code>{value}</code>
      </pre>
    </div>
  );
}

function renderLinkedText(text: string, matcher?: EntityMatcher | null) {
  if (!matcher) return text;
  const segments = splitTextWithEntities(text, matcher);
  if (segments.length === 1 && segments[0].type === 'text') return text;
  return segments.map((seg, idx) =>
    seg.type === 'text' ? (
      <Fragment key={idx}>{seg.text}</Fragment>
    ) : (
      <EntityChip key={`${seg.match.kind}-${seg.match.id}-${idx}`} match={seg.match} />
    )
  );
}

function renderInlines(tokens: InlineToken[], matcher?: EntityMatcher | null) {
  return tokens.map((token, idx) => {
    switch (token.type) {
      case 'text':
        return <Fragment key={idx}>{renderLinkedText(token.text, matcher)}</Fragment>;
      case 'strong':
        return <strong key={idx}>{renderInlines(token.children, matcher)}</strong>;
      case 'em':
        return <em key={idx}>{renderInlines(token.children, matcher)}</em>;
      case 'code':
        return <code key={idx}>{token.text}</code>;
      case 'link':
        return (
          <a
            key={idx}
            className="p2f-md-link"
            href={token.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {token.text}
          </a>
        );
      case 'image':
        return (
          <img
            key={idx}
            className="p2f-md-img"
            src={token.src}
            alt={token.alt}
            loading="lazy"
          />
        );
    }
  });
}

function renderBlock(block: MarkdownBlock, key: number, matcher?: EntityMatcher | null) {
  switch (block.type) {
    case 'heading': {
      const children = renderInlines(block.children, matcher);
      if (block.level === 1) return <h1 key={key}>{children}</h1>;
      if (block.level === 2) return <h2 key={key}>{children}</h2>;
      if (block.level === 3) return <h3 key={key}>{children}</h3>;
      return <h4 key={key}>{children}</h4>;
    }
    case 'paragraph':
      return <p key={key}>{renderInlines(block.children, matcher)}</p>;
    case 'code':
      return <CodeBlock key={key} lang={block.lang} value={block.value} />;
    case 'blockquote':
      return (
        <blockquote key={key}>
          {block.blocks.map((inner, i) => renderBlock(inner, i, matcher))}
        </blockquote>
      );
    case 'hr':
      return <hr key={key} />;
    case 'list':
      return block.ordered ? (
        <ol key={key}>
          {block.items.map((item, i) => (
            <li key={i}>{renderInlines(item, matcher)}</li>
          ))}
        </ol>
      ) : (
        <ul key={key}>
          {block.items.map((item, i) => (
            <li key={i}>{renderInlines(item, matcher)}</li>
          ))}
        </ul>
      );
    case 'table':
      return (
        <div key={key} className="p2f-md-table-wrap">
          <table>
            <thead>
              <tr>
                {block.headers.map((cell, ci) => (
                  <th
                    key={ci}
                    style={
                      block.aligns[ci] ? { textAlign: block.aligns[ci] ?? undefined } : undefined
                    }
                  >
                    {renderInlines(cell, matcher)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td
                      key={ci}
                      style={
                        block.aligns[ci] ? { textAlign: block.aligns[ci] ?? undefined } : undefined
                      }
                    >
                      {renderInlines(cell, matcher)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

export function AutoLinkMarkdown({ content, matcher, className }: AutoLinkMarkdownProps) {
  const blocks = useMemo(() => parseMarkdown(content), [content]);
  return (
    <div className={className ? `p2f-md ${className}` : 'p2f-md'}>
      {blocks.map((block, idx) => renderBlock(block, idx, matcher))}
    </div>
  );
}
