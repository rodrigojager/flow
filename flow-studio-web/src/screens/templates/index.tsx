import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { errorText } from '../../api/client';
import { Button, Icon } from '../../design';
import { t, useLocale } from '../../i18n';
import { openDraftInEditor } from '../home/editor-draft';
import { TemplateCard } from './TemplateCard';
import { TemplatePreview } from './TemplatePreview';
import { templatesApi, type TemplateDetails, type TemplateSummary } from './templates-api';
import './templates.css';

type Notice = { tone: 'ok' | 'error'; text: string };

function matches(template: TemplateSummary, query: string): boolean {
    if (!query) return true;
    const text = [template.name, template.description, ...(template.tags ?? [])].join(' ').toLocaleLowerCase();
    return text.includes(query.toLocaleLowerCase());
}

/** Saves a blob through a temporary link, as a download of the browser. */
function download(blob: Blob, fileName: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Templates (W3): the shipped templates and the personal library (`GET /api/templates`) as card grids, with search,
 * Import (a file picker, a link, or a file dropped anywhere on the screen), Preview, "Use template", and Rename,
 * Export and Delete. An imported template shows its inspection before its first use. Nothing runs from here: a used
 * template opens as an unsaved draft in the editor.
 */
export default function TemplatesScreen() {
    useLocale();
    const [templates, setTemplates] = useState<TemplateSummary[]>();
    const [query, setQuery] = useState('');
    const [notice, setNotice] = useState<Notice>();
    const [busy, setBusy] = useState(false);
    const [previewId, setPreviewId] = useState<string>();
    const [importOpen, setImportOpen] = useState(false);
    const [link, setLink] = useState('');
    const [dragging, setDragging] = useState(false);
    const filePicker = useRef<HTMLInputElement>(null);

    const load = useCallback(async () => {
        try {
            setTemplates((await templatesApi.list()).templates);
        } catch (failure) {
            setNotice({ tone: 'error', text: t('templates.loadFailed', { error: errorText(failure) }) });
        }
    }, []);

    useEffect(() => { void load(); }, [load]);

    const act = async (work: () => Promise<void>) => {
        setBusy(true);
        try {
            await work();
        } finally {
            setBusy(false);
        }
    };

    const imported = async (details: Promise<TemplateDetails>) => act(async () => {
        setNotice(undefined);
        try {
            const answer = await details;
            setNotice({ tone: 'ok', text: t('templates.import.done', { name: answer.template.name }) });
            setImportOpen(false);
            setLink('');
            await load();
            // An imported template shows its inspection before anything else.
            setPreviewId(answer.template.id);
        } catch (failure) {
            setNotice({ tone: 'error', text: t('templates.import.refused', { error: errorText(failure) }) });
        }
    });

    const importFile = (file: File | undefined) => {
        if (file) void imported(templatesApi.importFile(file));
    };

    const use = (template: TemplateSummary, inspected: boolean) => act(async () => {
        if (!template.inspected && !inspected) {
            setPreviewId(template.id);
            return;
        }
        try {
            const answer = await templatesApi.use(template.id, inspected);
            openDraftInEditor({ graph: answer.graph, origin: 'template', templateId: template.id });
        } catch (failure) {
            setNotice({ tone: 'error', text: t('templates.useFailed', { name: template.name, error: errorText(failure) }) });
        }
    });

    const exportTemplate = (template: TemplateSummary) => act(async () => {
        try {
            download(await templatesApi.exportZip(template.id), `${template.id}.flow-template.zip`);
            setNotice({ tone: 'ok', text: t('templates.exported', { name: template.name }) });
        } catch (failure) {
            setNotice({ tone: 'error', text: t('templates.exportFailed', { name: template.name, error: errorText(failure) }) });
        }
    });

    const rename = (template: TemplateSummary, name: string) => act(async () => {
        try {
            await templatesApi.rename(template.id, name);
            setNotice({ tone: 'ok', text: t('templates.renamed', { name }) });
            await load();
        } catch (failure) {
            setNotice({ tone: 'error', text: t('templates.renameFailed', { error: errorText(failure) }) });
        }
    });

    const remove = (template: TemplateSummary) => act(async () => {
        try {
            await templatesApi.remove(template.id);
            setNotice({ tone: 'ok', text: t('templates.deleted', { name: template.name }) });
            await load();
        } catch (failure) {
            setNotice({ tone: 'error', text: t('templates.deleteFailed', { name: template.name, error: errorText(failure) }) });
        }
    });

    const onDragOver = (event: DragEvent) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDragging(true);
    };
    const onDrop = (event: DragEvent) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDragging(false);
        importFile(event.dataTransfer.files[0]);
    };

    const shown = (templates ?? []).filter(template => matches(template, query.trim()));
    const shipped = shown.filter(template => template.origin === 'shipped');
    const mine = shown.filter(template => template.origin !== 'shipped');
    const hasMine = (templates ?? []).some(template => template.origin !== 'shipped');
    const preview = templates?.find(template => template.id === previewId);

    const grid = (items: TemplateSummary[], testId: string) => (
        <ul className="fs-tpl-grid" data-testid={testId}>
            {items.map(template => (
                <TemplateCard
                    key={template.id}
                    template={template}
                    busy={busy}
                    onPreview={() => setPreviewId(template.id)}
                    onUse={() => void use(template, false)}
                    onExport={() => void exportTemplate(template)}
                    onRename={name => void rename(template, name)}
                    onDelete={() => void remove(template)}
                />
            ))}
        </ul>
    );

    return (
        <section
            className="fs-screen fs-tpl-screen"
            data-testid="screen-templates"
            data-dragging={dragging || undefined}
            aria-labelledby="screen-templates-title"
            onDragOver={onDragOver}
            onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
            onDrop={onDrop}
        >
            <div className="fs-tpl-head">
                <div className="fs-tpl-head__text">
                    <h1 id="screen-templates-title" className="fs-screen__title">{t('templates.title')}</h1>
                    <p className="fs-screen__summary">{t('templates.summary')}</p>
                </div>
                <label className="fs-tpl-search">
                    <span className="sr-only">{t('templates.search')}</span>
                    <Icon name="search" size={14} />
                    <input className="fs-input" type="search" data-testid="templates-search" placeholder={t('templates.search')} value={query} onChange={event => setQuery(event.target.value)} />
                </label>
                <Button icon="upload" aria-expanded={importOpen} data-testid="templates-import" onClick={() => setImportOpen(!importOpen)}>{t('templates.import.button')}</Button>
            </div>

            {importOpen ? (
                <section className="fs-tpl-import" data-testid="templates-import-panel" aria-labelledby="fs-tpl-import-title">
                    <h2 id="fs-tpl-import-title" className="fs-tpl-import__title">{t('templates.import.title')}</h2>
                    <p className="fs-hint">{t('templates.import.lead')}</p>
                    <div className="fs-tpl-import__row">
                        <Button icon="folder" disabled={busy} data-testid="templates-import-file" onClick={() => filePicker.current?.click()}>{t('templates.import.file')}</Button>
                        <form
                            className="fs-tpl-import__link"
                            onSubmit={event => {
                                event.preventDefault();
                                if (link.trim()) void imported(templatesApi.importLink(link.trim()));
                            }}
                        >
                            <input className="fs-input" type="url" data-testid="templates-import-link" aria-label={t('templates.import.link')} placeholder={t('templates.import.linkPlaceholder')} value={link} onChange={event => setLink(event.target.value)} />
                            <Button type="submit" variant="primary" icon="link" disabled={busy || !link.trim()} data-testid="templates-import-link-submit">{t('templates.import.fromLink')}</Button>
                        </form>
                    </div>
                </section>
            ) : null}
            <input
                ref={filePicker}
                type="file"
                accept=".zip,application/zip"
                hidden
                data-testid="templates-import-input"
                onChange={event => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    importFile(file);
                }}
            />

            <div className="fs-notice" role={notice?.tone === 'error' ? 'alert' : 'status'} aria-live="polite" data-testid="templates-notice" data-tone={notice?.tone}>{notice?.text}</div>
            {dragging ? <div className="fs-tpl-drop" aria-hidden="true"><Icon name="upload" size={20} />{t('templates.import.drop')}</div> : null}

            {templates === undefined ? (
                <p className="fs-hint" role="status">{t('templates.loading')}</p>
            ) : (
                <>
                    <section className="fs-section" aria-labelledby="fs-tpl-shipped-title">
                        <h2 id="fs-tpl-shipped-title" className="fs-section__title">{t('templates.shipped')}</h2>
                        {shipped.length ? grid(shipped, 'templates-shipped') : null}
                    </section>
                    <section className="fs-section" aria-labelledby="fs-tpl-mine-title">
                        <h2 id="fs-tpl-mine-title" className="fs-section__title">{t('templates.mine')}</h2>
                        {mine.length ? grid(mine, 'templates-mine') : hasMine ? null : (
                            <div className="fs-tpl-empty" data-testid="templates-mine-empty"><p>{t('templates.mineEmpty')}</p></div>
                        )}
                        <p className="fs-hint fs-tpl-save-hint"><Icon name="sparkles" size={14} /><span>{t('templates.saveHint')}</span></p>
                    </section>
                    {query.trim() && !shown.length ? <p className="fs-hint" data-testid="templates-no-result">{t('templates.noResult')}</p> : null}
                </>
            )}

            <TemplatePreview template={preview} busy={busy} onClose={() => setPreviewId(undefined)} onUse={(template, inspected) => void use(template, inspected)} />
        </section>
    );
}
