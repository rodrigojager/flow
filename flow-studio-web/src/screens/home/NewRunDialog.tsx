import { Dialog } from 'radix-ui';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError, type FlowStudioGraph, type GraphListing, type Preset } from '../../api/client';
import { navigate } from '../../app/router';
import { api } from '../../app/session';
import { Button, CodeBox, Field, Segmented } from '../../design';
import { t } from '../../i18n';
import { entryFieldsOf, promptFieldOf, type EntryField } from './entry-fields';
import { draftOf, EntryFieldControl, valueOf, type FieldDraft } from './EntryFieldControl';
import { InputKindPill } from './InputKindPill';
import { buildRunRequest, cliEquivalent, DEFAULT_RUN_OPTIONS, type RunOptions } from './run-request';

/** The prompt text with the attached workspace files listed after it, which is how a prompt flow receives them. */
function promptWithAttachments(text: string, attachments: string[]): string {
    if (!attachments.length) return text;
    return `${text.trimEnd()}\n\n${t('home.run.attachmentsHeading')}\n${attachments.map(file => `- ${file}`).join('\n')}`;
}

export interface NewRunDialogProps {
    /** The flow to run; the dialog is closed when undefined. */
    flow: GraphListing | undefined;
    onClose(): void;
}

/** New run: one click, prompt (with attachments) or form from the Entry schema; presets; run options; the CLI command. */
export function NewRunDialog({ flow, onClose }: NewRunDialogProps) {
    // The dialog opens from table buttons, not from a Dialog.Trigger, so it restores focus to the opener itself.
    const opener = useRef<HTMLElement | null>(null);
    const rememberOpener = () => {
        opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    };
    const restoreFocus = (event: Event) => {
        event.preventDefault();
        opener.current?.focus();
        opener.current = null;
    };
    return (
        <Dialog.Root open={Boolean(flow)} onOpenChange={open => { if (!open) onClose(); }}>
            <Dialog.Portal>
                <Dialog.Overlay className="fs-home-overlay" />
                <Dialog.Content className="fs-home-dialog" data-testid="new-run-dialog" aria-describedby="new-run-description" onOpenAutoFocus={rememberOpener} onCloseAutoFocus={restoreFocus}>
                    {flow ? <NewRunForm key={flow.path} flow={flow} /> : null}
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}

function NewRunForm({ flow }: { flow: GraphListing }) {
    const [graph, setGraph] = useState<FlowStudioGraph>();
    const [loadError, setLoadError] = useState<string>();
    const [presets, setPresets] = useState<Preset[]>([]);
    const [drafts, setDrafts] = useState<Record<string, FieldDraft>>({});
    const [attachments, setAttachments] = useState<string[]>([]);
    const [attachment, setAttachment] = useState('');
    const [options, setOptions] = useState<RunOptions>(DEFAULT_RUN_OPTIONS);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [formError, setFormError] = useState<string>();
    const [busy, setBusy] = useState(false);
    const [presetName, setPresetName] = useState('');
    const [selectedPreset, setSelectedPreset] = useState('');
    const [presetNote, setPresetNote] = useState<string>();

    const fields = useMemo(() => (graph ? entryFieldsOf(graph) : []), [graph]);
    const promptField = flow.inputKind === 'prompt' ? promptFieldOf(fields) : undefined;
    const shownFields: EntryField[] = flow.inputKind === 'form' ? fields : [];

    useEffect(() => {
        let live = true;
        api().graph(flow.path).then(
            response => {
                if (!live) return;
                setGraph(response.graph);
                setDrafts(Object.fromEntries(entryFieldsOf(response.graph).map(field => [field.name, draftOf(field, field.defaultValue)])));
            },
            failure => live && setLoadError(t('home.run.loadFailed', { detail: failure instanceof Error ? failure.message : String(failure) }))
        );
        api().presets(flow.id).then(response => live && setPresets(response.presets), () => undefined);
        return () => { live = false; };
    }, [flow.path, flow.id]);

    /** The run input from what the user typed: declared values without empty fields. */
    const input = useMemo<Record<string, unknown>>(() => {
        const result: Record<string, unknown> = {};
        for (const field of fields) {
            if (field === promptField) {
                const text = typeof drafts[field.name] === 'string' ? drafts[field.name] as string : '';
                if (text.trim()) result[field.name] = promptWithAttachments(text, attachments);
                continue;
            }
            const value = valueOf(field, drafts[field.name] ?? '');
            if (value !== undefined && (flow.inputKind === 'form' || field.defaultValue !== undefined)) result[field.name] = value;
        }
        return result;
    }, [fields, drafts, attachments, promptField, flow.inputKind]);

    const setDraft = (name: string, value: FieldDraft) => {
        setDrafts(current => ({ ...current, [name]: value }));
        setErrors(current => {
            const { [name]: _removed, ...rest } = current;
            return rest;
        });
    };

    const missingRequired = (): Record<string, string> => {
        const asked = promptField ? [promptField] : shownFields;
        return Object.fromEntries(asked.filter(field => field.required && input[field.name] === undefined).map(field => [field.name, t('home.run.required')]));
    };

    const start = async (event: FormEvent) => {
        event.preventDefault();
        if (!graph || busy) return;
        const missing = missingRequired();
        setErrors(missing);
        setFormError(undefined);
        if (Object.keys(missing).length) return;
        setBusy(true);
        try {
            const response = await api().startRun(buildRunRequest(graph, flow.path, input, options));
            navigate(`/runs/${encodeURIComponent(response.run.id)}`);
        } catch (failure) {
            setBusy(false);
            if (failure instanceof ApiError && failure.errors.length) {
                const byField: Record<string, string> = {};
                const general: string[] = [];
                for (const item of failure.errors) {
                    const name = item.field.split('.')[0];
                    if (name && fields.some(field => field.name === name)) byField[name] ??= item.message;
                    else general.push(item.message);
                }
                setErrors(byField);
                setFormError(general.length ? general.join(' ') : t('home.run.invalid'));
            } else {
                setFormError(t('home.run.startFailed', { detail: failure instanceof Error ? failure.message : String(failure) }));
            }
        }
    };

    const applyPreset = (name: string) => {
        setSelectedPreset(name);
        setPresetNote(undefined);
        const preset = presets.find(item => item.name === name);
        if (!preset) return;
        setDrafts(Object.fromEntries(fields.map(field => [field.name, draftOf(field, preset.values[field.name] ?? field.defaultValue)])));
        setAttachments([]);
        setErrors({});
    };

    const savePreset = async () => {
        const name = presetName.trim();
        if (!name) return;
        try {
            const response = await api().savePreset(flow.id, name, input);
            setPresets(current => [...current.filter(item => item.name !== name), response.preset]);
            setSelectedPreset(name);
            setPresetName('');
            setPresetNote(t('home.run.presetSaved', { name }));
        } catch (failure) {
            setPresetNote(failure instanceof ApiError && failure.errors.length ? failure.errors.map(item => item.message).join(' ') : t('home.run.presetFailed', { detail: failure instanceof Error ? failure.message : String(failure) }));
        }
    };

    const deletePreset = async () => {
        if (!selectedPreset) return;
        try {
            await api().deletePreset(flow.id, selectedPreset);
            setPresets(current => current.filter(item => item.name !== selectedPreset));
            setPresetNote(t('home.run.presetDeleted', { name: selectedPreset }));
            setSelectedPreset('');
        } catch (failure) {
            setPresetNote(t('home.run.presetFailed', { detail: failure instanceof Error ? failure.message : String(failure) }));
        }
    };

    const addAttachment = () => {
        const file = attachment.trim().replace(/\\/g, '/');
        if (!file || attachments.includes(file)) return;
        setAttachments(current => [...current, file]);
        setAttachment('');
    };

    const hasInput = flow.inputKind !== 'one-click';

    return (
        <form className="fs-home-dialog__form" onSubmit={start} noValidate>
            <header className="fs-home-dialog__head">
                <Dialog.Title className="fs-home-dialog__title">{t('home.run.title', { name: flow.name })}</Dialog.Title>
                <InputKindPill kind={flow.inputKind} />
                <span className="fs-grow" />
                <Dialog.Close asChild>
                    <Button variant="ghost" icon="x" iconOnly aria-label={t('home.run.close')} />
                </Dialog.Close>
            </header>
            <Dialog.Description id="new-run-description" className="fs-home-dialog__description">
                {t(`home.run.describe.${flow.inputKind === 'prompt' || flow.inputKind === 'form' ? flow.inputKind : 'one-click'}`)}
            </Dialog.Description>

            {loadError ? <p className="fs-home-error" role="alert">{loadError}</p> : null}
            {!graph && !loadError ? <p className="fs-home-hint" role="status">{t('home.loading')}</p> : null}

            {graph && hasInput ? (
                <section className="fs-home-dialog__section" aria-labelledby="new-run-presets">
                    <h3 id="new-run-presets" className="fs-label">{t('home.run.presets')}</h3>
                    <div className="fs-home-dialog__row">
                        <label className="sr-only" htmlFor="new-run-preset">{t('home.run.presetPick')}</label>
                        <select id="new-run-preset" className="fs-input" value={selectedPreset} onChange={event => applyPreset(event.target.value)} data-testid="preset-select">
                            <option value="">{presets.length ? t('home.run.presetNone') : t('home.run.presetEmpty')}</option>
                            {presets.map(preset => <option key={preset.name} value={preset.name}>{preset.name}</option>)}
                        </select>
                        <Button size="sm" variant="danger" icon="trash" disabled={!selectedPreset} onClick={() => void deletePreset()}>{t('home.run.presetDelete')}</Button>
                    </div>
                </section>
            ) : null}

            {graph && promptField ? (
                <section className="fs-home-dialog__section">
                    <EntryFieldControl field={promptField} draft={drafts[promptField.name] ?? ''} error={errors[promptField.name]} onChange={value => setDraft(promptField.name, value)} />
                    <div className="fs-home-dialog__row">
                        <label className="sr-only" htmlFor="new-run-attachment">{t('home.run.attachmentLabel')}</label>
                        <input
                            id="new-run-attachment"
                            className="fs-input"
                            value={attachment}
                            placeholder={t('home.run.attachmentPlaceholder')}
                            onChange={event => setAttachment(event.target.value)}
                            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addAttachment(); } }}
                        />
                        <Button size="sm" icon="paperclip" disabled={!attachment.trim()} onClick={addAttachment}>{t('home.run.attach')}</Button>
                    </div>
                    {attachments.length ? (
                        <ul className="fs-home-attachments" aria-label={t('home.run.attachments')}>
                            {attachments.map(file => (
                                <li key={file} className="fs-chip">
                                    <span className="mono">{file}</span>
                                    <button type="button" className="fs-home-attachments__remove" aria-label={t('home.run.detach', { file })} onClick={() => setAttachments(current => current.filter(item => item !== file))}>×</button>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                </section>
            ) : null}

            {graph && shownFields.length ? (
                <section className="fs-home-dialog__section fs-home-dialog__fields" data-testid="run-form">
                    {shownFields.map(field => (
                        <EntryFieldControl key={field.name} field={field} draft={drafts[field.name] ?? ''} error={errors[field.name]} onChange={value => setDraft(field.name, value)} />
                    ))}
                </section>
            ) : null}

            {graph && hasInput ? (
                <div className="fs-home-dialog__row">
                    <label className="sr-only" htmlFor="new-run-preset-name">{t('home.run.presetName')}</label>
                    <input id="new-run-preset-name" className="fs-input" value={presetName} placeholder={t('home.run.presetName')} onChange={event => setPresetName(event.target.value)} />
                    <Button size="sm" icon="plus" disabled={!presetName.trim()} onClick={() => void savePreset()}>{t('home.run.presetSave')}</Button>
                </div>
            ) : null}
            {presetNote ? <p className="fs-home-hint" role="status">{presetNote}</p> : null}

            <details className="fs-home-dialog__options" open={flow.inputKind === 'one-click'}>
                <summary>{t('home.run.options')}</summary>
                <div className="fs-home-dialog__fields">
                    <div className="fs-field">
                        <span className="fs-field__label">{t('home.run.mode')}</span>
                        <Segmented
                            label={t('home.run.mode')}
                            testId="run-mode"
                            value={options.mode}
                            onChange={mode => setOptions(current => ({ ...current, mode }))}
                            options={[{ value: 'real', label: t('home.run.modeReal') }, { value: 'simulated', label: t('home.run.modeSimulated') }]}
                        />
                    </div>
                    <Field label={t('home.run.model')} help={t('home.run.modelHelp')}>
                        <input className="fs-input" value={options.model} placeholder="openai/gpt-5" onChange={event => setOptions(current => ({ ...current, model: event.target.value }))} />
                    </Field>
                    <Field label={t('home.run.maxSteps')}>
                        <input className="fs-input" type="number" min={1} step={1} value={options.maxSteps} onChange={event => setOptions(current => ({ ...current, maxSteps: event.target.value }))} />
                    </Field>
                    <Field label={t('home.run.maxCost')} help={t('home.run.maxCostHelp')}>
                        <input className="fs-input" type="number" min={0} step="any" value={options.maxCostUsd} onChange={event => setOptions(current => ({ ...current, maxCostUsd: event.target.value }))} />
                    </Field>
                </div>
            </details>

            <div className="fs-home-dialog__section">
                <h3 className="fs-label">{t('home.run.cli')}</h3>
                <CodeBox label={t('home.run.cli')} code={cliEquivalent(flow.path, input, options)} wrap />
            </div>

            {formError ? <p className="fs-home-error" role="alert" data-testid="run-error">{formError}</p> : null}

            <footer className="fs-home-dialog__foot">
                <Dialog.Close asChild>
                    <Button>{t('home.run.cancel')}</Button>
                </Dialog.Close>
                <Button type="submit" variant="primary" icon="play" disabled={!graph || busy} data-testid="start-run">
                    {busy ? t('home.flows.starting') : t('home.run.start')}
                </Button>
            </footer>
        </form>
    );
}
