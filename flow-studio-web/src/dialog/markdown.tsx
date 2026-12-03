/**
 * A small, safe Markdown renderer for the markdown viewer: headings, paragraphs, lists, block quotes, fenced code,
 * rules, and inline bold, italic, code and links. It builds React elements only (no raw HTML is ever inserted);
 * links keep http(s) and mailto targets and open outside the Studio.
 */
import type { ReactNode } from 'react';

const SAFE_LINK = /^(https?:|mailto:)/i;
const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)|(\[[^\]]+\]\([^)\s]+\))/;

function inline(text: string, keyPrefix: string): ReactNode[] {
    const out: ReactNode[] = [];
    let rest = text;
    let index = 0;
    while (rest) {
        const match = INLINE.exec(rest);
        if (!match) {
            out.push(rest);
            break;
        }
        if (match.index > 0) out.push(rest.slice(0, match.index));
        const token = match[0];
        const key = `${keyPrefix}-${index++}`;
        if (match[1]) out.push(<code key={key}>{token.slice(1, -1)}</code>);
        else if (match[2]) out.push(<strong key={key}>{inline(token.slice(2, -2), key)}</strong>);
        else if (match[3]) out.push(<em key={key}>{inline(token.slice(1, -1), key)}</em>);
        else {
            const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
            const href = link?.[2] ?? '';
            out.push(SAFE_LINK.test(href)
                ? <a key={key} href={href} target="_blank" rel="noopener noreferrer">{inline(link?.[1] ?? '', key)}</a>
                : <span key={key}>{inline(link?.[1] ?? token, key)}</span>);
        }
        rest = rest.slice(match.index + token.length);
    }
    return out;
}

/** `baseLevel` is the heading level a `#` heading gets, so the document fits the page's outline. */
export function Markdown({ text, baseLevel = 3 }: { text: string; baseLevel?: number }) {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const blocks: ReactNode[] = [];
    let index = 0;
    while (index < lines.length) {
        const line = lines[index];
        const key = `b${index}`;
        if (/^```/.test(line)) {
            const body: string[] = [];
            index += 1;
            while (index < lines.length && !/^```/.test(lines[index])) body.push(lines[index++]);
            index += 1;
            blocks.push(<pre key={key} className="fs-md__code"><code>{body.join('\n')}</code></pre>);
            continue;
        }
        const heading = /^(#{1,6})\s+(.*)$/.exec(line);
        if (heading) {
            const level = Math.min(heading[1].length + baseLevel - 1, 6);
            const Tag = `h${level}` as 'h3';
            blocks.push(<Tag key={key}>{inline(heading[2], key)}</Tag>);
            index += 1;
            continue;
        }
        if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
            blocks.push(<hr key={key} />);
            index += 1;
            continue;
        }
        if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
            const ordered = /^\s*\d+[.)]\s+/.test(line);
            const items: string[] = [];
            while (index < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[index])) items.push(lines[index++].replace(/^\s*([-*+]|\d+[.)])\s+/, ''));
            const List = ordered ? 'ol' : 'ul';
            blocks.push(<List key={key}>{items.map((item, n) => <li key={n}>{inline(item, `${key}-${n}`)}</li>)}</List>);
            continue;
        }
        if (/^>\s?/.test(line)) {
            const quote: string[] = [];
            while (index < lines.length && /^>\s?/.test(lines[index])) quote.push(lines[index++].replace(/^>\s?/, ''));
            blocks.push(<blockquote key={key}>{inline(quote.join(' '), key)}</blockquote>);
            continue;
        }
        if (!line.trim()) {
            index += 1;
            continue;
        }
        const paragraph: string[] = [];
        while (index < lines.length && lines[index].trim() && !/^(#{1,6}\s|```|>|\s*([-*+]|\d+[.)])\s+)/.test(lines[index])) paragraph.push(lines[index++]);
        blocks.push(<p key={key}>{inline(paragraph.join(' '), key)}</p>);
    }
    return <div className="fs-md">{blocks}</div>;
}
