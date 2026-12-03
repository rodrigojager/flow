import { useEffect, useState } from 'react';
import type { FlowStudioGraph } from 'flow-studio-shared';
import { errorText } from '../../api/client';
import { navigate } from '../../app/router';
import { Button, Field, Icon, type IconName } from '../../design';
import { t } from '../../i18n';
import { Modal } from '../editor/Modal';
import { LIBRARY_ICONS } from '../pack/model';
import { templatesApi, type TemplateCandidates, type TemplateSummary } from './templates-api';
import './templates.css';

export interface SaveAsTemplateDialogProps {
    open: boolean;
    onOpenChange(open: boolean): void;
    graph: FlowStudioGraph;
    /** The graph's file in the workspace, recorded as the template's origin. */
    path?: string;
}

interface Form {
    name: string;
    description: string;
    icon: IconName;
    tags: string;
    files: string[];
    presets: string[];
    connectors: string[];
}

function initialForm(graph: FlowStudioGraph): Form {
    return { name: graph.name ?? '', description: graph.description ?? '', icon: 'sparkles', tags: (graph.tags ?? []).join(', '), files: [], presets: [], connectors: [] };
}

/** The connectors the graph's steps call. */
function usedConnectors(graph: FlowStudioGraph): string[] {
    return graph.nodes.map(node => node.mcp?.server ?? '').filter(Boolean);
}

function Checklist({ legend, items, chosen, onChange, testId, render }: {
    legend: string;
    items: string[];
    chosen: string[];
    onChange(next: string[]): void;
    testId: string;
    render?(item: string): string;
}) {
    return (
        <fieldset className="fs-tpl-check" data-testid={testId}>
            <legend className="fs-field__label">{legend}</legend>
            {items.length ? items.map(item => (
                <label key={item} className="fs-tpl-check__row">
                    <input type="checkbox" checked={chosen.includes(item)} onChange={event => onChange(event.target.checked ? [...chosen, item] : chosen.filter(other => other !== item))} />
                    <span className="mono">{render ? render(item) : item}</span>
                </label>
            )) : <p className="fs-hint">{t('templates.save.noneAvailable')}</p>}
        </fieldset>
    );
}

/**
 * "Save as template" of the editor: name, description, icon, tags and checklists of the workspace files, presets and
 * connectors to include (`POST /api/templates/candidates`), saved with `POST /api/templates`; then a link to
 * "My templates".
 */
export function SaveAsTemplateDialog({ open, onOpenChange, graph, path }: SaveAsTemplateDialogProps) {
    const [form, setForm] = useState<Form>(() => initialForm(graph));
    const [candidates, setCandidates] = useState<TemplateCandidates>();
    const [error, setError] = useState<string>();
    const [busy, setBusy] = useState(false);
    const [saved, setSaved] = useState<TemplateSummary>();

    useEffect(() => {
        if (!open) return;
        setForm(initialForm(graph));
        setSaved(undefined);
        setError(undefined);
        setCandidates(undefined);
        let alive = true;
        templatesApi.candidates({ graph, graphPath: path }).then(answer => {
            if (!alive) return;
            setCandidates(answer);
            const used = usedConnectors(graph);
            setForm(current => ({
                ...current,
                files: answer.files.filter(file => file.referenced).map(file => file.path),
                connectors: answer.connectors.filter(connector => used.includes(connector))
            }));
        }, failure => { if (alive) setError(errorText(failure)); });
        return () => { alive = false; };
        // The form is filled once per opening, from the graph as it is then.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const change = (patch: Partial<Form>) => setForm(current => ({ ...current, ...patch }));
    const referenced = new Set(candidates?.files.filter(file => file.referenced).map(file => file.path));

    const save = async () => {
        setBusy(true);
        setError(undefined);
        try {
            const answer = await templatesApi.save({
                graph,
                graphPath: path,
                name: form.name.trim(),
                description: form.description.trim(),
                icon: form.icon,
                tags: form.tags.split(',').map(tag => tag.trim()).filter(Boolean),
                files: form.files,
                presets: form.presets,
                connectors: form.connectors
            });
            setSaved(answer.template);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const footer = saved ? (
        <>
            <Button onClick={() => onOpenChange(false)}>{t('templates.save.close')}</Button>
            <Button variant="primary" icon="grid" data-testid="save-template-open-library" onClick={() => { onOpenChange(false); navigate('/templates'); }}>{t('templates.save.openLibrary')}</Button>
        </>
    ) : (
        <>
            <Button onClick={() => onOpenChange(false)}>{t('templates.cancel')}</Button>
            <Button variant="primary" icon="check" data-testid="save-template-submit" disabled={busy || !form.name.trim()} onClick={() => void save()}>{t('templates.save.submit')}</Button>
        </>
    );

    return (
        <Modal open={open} onOpenChange={onOpenChange} title={t('templates.save.title')} description={t('templates.save.lead')} testId="save-template-dialog" wide footer={footer}>
            {saved ? (
                <p className="fs-tpl-saved" role="status" data-testid="save-template-done"><Icon name="check" size={14} />{t('templates.save.done', { name: saved.name })}</p>
            ) : (
                <div className="fs-tpl-save">
                    <div className="fs-tpl-save__col">
                        <Field label={t('templates.save.name')}>
                            <input className="fs-input" data-testid="save-template-name" value={form.name} maxLength={80} onChange={event => change({ name: event.target.value })} />
                        </Field>
                        <Field label={t('templates.save.description')}>
                            <textarea className="fs-input" data-testid="save-template-description" value={form.description} maxLength={2000} onChange={event => change({ description: event.target.value })} />
                        </Field>
                        <Field label={t('templates.save.tags')} help={t('templates.save.tagsHelp')}>
                            <input className="fs-input" data-testid="save-template-tags" value={form.tags} onChange={event => change({ tags: event.target.value })} />
                        </Field>
                        <div className="fs-field">
                            <span className="fs-field__label" id="fs-tpl-save-icon">{t('templates.save.icon')}</span>
                            <div className="fs-tpl-icons" role="group" aria-labelledby="fs-tpl-save-icon" data-testid="save-template-icons">
                                {LIBRARY_ICONS.map(name => (
                                    <button key={name} type="button" className="fs-tpl-icons__option" aria-pressed={form.icon === name} aria-label={name} title={name} onClick={() => change({ icon: name })}>
                                        <Icon name={name} size={16} />
                                    </button>
                                ))}
                            </div>
                        </div>
                    </div>
                    <div className="fs-tpl-save__col">
                        {candidates ? (
                            <>
                                <Checklist
                                    legend={t('templates.save.files')}
                                    items={candidates.files.map(file => file.path)}
                                    chosen={form.files}
                                    onChange={files => change({ files })}
                                    testId="save-template-files"
                                    render={file => (referenced.has(file) ? t('templates.save.referenced', { file }) : file)}
                                />
                                <Checklist legend={t('templates.save.presets')} items={candidates.presets} chosen={form.presets} onChange={presets => change({ presets })} testId="save-template-presets" />
                                <Checklist legend={t('templates.save.connectors')} items={candidates.connectors} chosen={form.connectors} onChange={connectors => change({ connectors })} testId="save-template-connectors" />
                            </>
                        ) : !error ? <p role="status" className="fs-hint">{t('templates.loading')}</p> : null}
                    </div>
                </div>
            )}
            {error ? <p className="fs-field__error" role="alert" data-testid="save-template-error">{error}</p> : null}
        </Modal>
    );
}
