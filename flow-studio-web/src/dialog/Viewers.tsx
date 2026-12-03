/**
 * The read-only viewers of a dialog (`dialog.show`, PLAN-interaction.md): text, markdown, image, video, audio,
 * table, chart, diff, PDF and HTML. Text kinds arrive as `text`, table and chart as `data`, media as a `url`
 * (a local `/api/runs/{id}/dialog/files/{i}` path, served with range requests, or an http(s) address).
 */
import { useEffect, useState } from 'react';
import { currentLocale, t } from '../i18n';
import { ChartViewer } from './ChartViewer';
import { Markdown } from './markdown';

export interface DialogViewer {
    kind: string;
    title?: string;
    text?: string;
    data?: unknown;
    url?: string;
}

/** Makes a viewer URL loadable by the page (local paths get the session token). */
export type ViewerUrl = (url: string) => string;

const MAX_TABLE_ROWS = 200;
const MAX_TABLE_COLUMNS = 12;

/**
 * Decided in W4: an HTML viewer renders in a frame sandboxed without `allow-scripts` (and without same origin),
 * and its document starts with a content security policy that blocks every network request.
 */
export const HTML_VIEWER_CSP = "default-src 'none'; img-src data:; media-src data:; font-src data:; style-src 'unsafe-inline'";

export function sandboxedHtml(html: string): string {
    const meta = `<meta http-equiv="Content-Security-Policy" content="${HTML_VIEWER_CSP}">`;
    return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, match => `${match}${meta}`) : `<!doctype html><html><head>${meta}</head><body>${html}</body></html>`;
}

function cellText(value: unknown): string {
    if (value === null || value === undefined) return '';
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function TableViewer({ data }: { data: unknown }) {
    const rows = Array.isArray(data) ? data : data && typeof data === 'object' && Array.isArray((data as Record<string, unknown>).rows) ? ((data as Record<string, unknown>).rows as unknown[]) : [];
    if (!rows.length) return <p className="fs-viewer__empty">{t('dialog.viewer.noRows')}</p>;
    const records: Array<Record<string, unknown>> = rows.map(row => (row && typeof row === 'object' && !Array.isArray(row) ? (row as Record<string, unknown>) : { value: row }));
    const columns = [...new Set(records.flatMap(row => Object.keys(row)))].slice(0, MAX_TABLE_COLUMNS);
    const shown = records.slice(0, MAX_TABLE_ROWS);
    return (
        <div className="fs-viewer__scroll" tabIndex={0} role="region" aria-label={t('dialog.viewer.tableAria', { count: records.length })}>
            <table className="fs-viewer__table">
                <thead><tr>{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
                <tbody>{shown.map((row, index) => <tr key={index}>{columns.map(column => <td key={column}>{cellText(row[column])}</td>)}</tr>)}</tbody>
            </table>
            {records.length > shown.length ? <p className="fs-viewer__more">{t('dialog.viewer.moreRows', { count: records.length - shown.length })}</p> : null}
        </div>
    );
}

function DiffViewer({ text }: { text: string }) {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const kind = (line: string) => (line.startsWith('+++') || line.startsWith('---') ? 'file' : line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'ctx');
    return (
        <pre className="fs-viewer__diff" tabIndex={0} role="region" aria-label={t('dialog.viewer.kinds.diff')}>
            {lines.map((line, index) => <span key={index} className={`fs-diff fs-diff--${kind(line)}`}>{line || ' '}{'\n'}</span>)}
        </pre>
    );
}

function HtmlViewer({ url, text, title, viewerUrl }: { url?: string; text?: string; title: string; viewerUrl: ViewerUrl }) {
    const local = Boolean(url && url.startsWith('/'));
    const [html, setHtml] = useState<string | undefined>(text);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        if (text !== undefined || !url || !local) return undefined;
        let alive = true;
        fetch(viewerUrl(url), { headers: { 'Accept-Language': currentLocale() } })
            .then(response => (response.ok ? response.text() : Promise.reject(new Error(String(response.status)))))
            .then(body => alive && setHtml(body))
            .catch(() => alive && setFailed(true));
        return () => { alive = false; };
    }, [url, text, local, viewerUrl]);
    if (!local && text === undefined) return url ? <a href={url} target="_blank" rel="noopener noreferrer">{t('dialog.viewer.open')}</a> : null;
    if (failed) return <p className="fs-viewer__empty">{t('dialog.viewer.loadFailed')}</p>;
    if (html === undefined) return <p className="fs-viewer__empty">{t('dialog.viewer.loading')}</p>;
    return <iframe className="fs-viewer__frame" title={title} sandbox="" referrerPolicy="no-referrer" srcDoc={sandboxedHtml(html)} data-testid="viewer-html-frame" />;
}

function MediaMissing() {
    return <p className="fs-viewer__empty">{t('dialog.viewer.noFile')}</p>;
}

function ViewerBody({ viewer, viewerUrl, title, headingLevel }: { viewer: DialogViewer; viewerUrl: ViewerUrl; title: string; headingLevel: number }) {
    const src = viewer.url ? viewerUrl(viewer.url) : undefined;
    switch (viewer.kind) {
        case 'markdown': return <Markdown text={viewer.text ?? ''} baseLevel={headingLevel} />;
        case 'diff': return <DiffViewer text={viewer.text ?? ''} />;
        case 'table': return <TableViewer data={viewer.data} />;
        case 'chart': return <ChartViewer data={viewer.data} title={viewer.title} />;
        case 'image': return src ? <img className="fs-viewer__image" src={src} alt={title} /> : <MediaMissing />;
        case 'video': return src ? <video className="fs-viewer__media" src={src} controls preload="metadata" aria-label={title} /> : <MediaMissing />;
        case 'audio': return src ? <audio className="fs-viewer__audio" src={src} controls preload="metadata" aria-label={title} /> : <MediaMissing />;
        case 'pdf': return src ? <iframe className="fs-viewer__frame fs-viewer__frame--pdf" src={src} title={title} referrerPolicy="no-referrer" /> : <MediaMissing />;
        case 'html': return <HtmlViewer url={viewer.url} text={viewer.text} title={title} viewerUrl={viewerUrl} />;
        default: return <pre className="fs-viewer__text" tabIndex={0}>{viewer.text ?? cellText(viewer.data)}</pre>;
    }
}

/** One viewer with its title (or the kind's name). Markdown headings start at `headingLevel`. */
export function Viewer({ viewer, viewerUrl, headingLevel = 3 }: { viewer: DialogViewer; viewerUrl: ViewerUrl; headingLevel?: number }) {
    const known = ['text', 'markdown', 'image', 'video', 'audio', 'table', 'chart', 'diff', 'pdf', 'html'].includes(viewer.kind);
    const title = viewer.title || t(`dialog.viewer.kinds.${known ? viewer.kind : 'text'}`);
    return (
        <figure className={`fs-viewer fs-viewer--${viewer.kind}`} data-testid={`viewer-${viewer.kind}`}>
            <figcaption className="fs-viewer__title">{title}</figcaption>
            <ViewerBody viewer={viewer} viewerUrl={viewerUrl} title={title} headingLevel={headingLevel} />
        </figure>
    );
}
