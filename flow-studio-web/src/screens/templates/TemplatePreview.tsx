import { useEffect, useState } from 'react';
import { Dialog } from 'radix-ui';
import { errorText, type SecretPresence } from '../../api/client';
import { api } from '../../app/session';
import { Button, Icon, Pill } from '../../design';
import { t } from '../../i18n';
import { GraphPreview } from './GraphPreview';
import { NeedBadges, originLine, templateIcon } from './TemplateCard';
import { templatesApi, type TemplateInspection, type TemplateSummary } from './templates-api';

export interface TemplatePreviewProps {
    template: TemplateSummary | undefined;
    busy: boolean;
    onClose(): void;
    /** "Use template"; `inspected` is true when the person confirmed the inspection of an imported template. */
    onUse(template: TemplateSummary, inspected: boolean): void;
}

function InspectionList({ title, items, testId }: { title: string; items: string[]; testId: string }) {
    return (
        <div className="fs-tpl-inspect__group" data-testid={testId}>
            <h4 className="fs-tpl-inspect__title">{title}</h4>
            {items.length ? (
                <ul className="fs-tpl-inspect__list">{items.map(item => <li key={item} className="mono">{item}</li>)}</ul>
            ) : <p className="fs-tpl-inspect__none">{t('templates.inspection.none')}</p>}
        </div>
    );
}

/** Every command, host, connector, secret, file and schedule the template brings. */
function Inspection({ inspection }: { inspection: TemplateInspection }) {
    return (
        <div className="fs-tpl-inspect" data-testid="template-inspection">
            <InspectionList title={t('templates.inspection.commands')} items={inspection.commands} testId="inspection-commands" />
            <InspectionList title={t('templates.inspection.hosts')} items={inspection.hosts} testId="inspection-hosts" />
            <InspectionList title={t('templates.inspection.connectors')} items={inspection.connectors.map(item => `${item.id}: ${item.command}`)} testId="inspection-connectors" />
            <InspectionList title={t('templates.inspection.secrets')} items={inspection.secrets} testId="inspection-secrets" />
            <InspectionList title={t('templates.inspection.files')} items={inspection.files} testId="inspection-files" />
            <InspectionList title={t('templates.inspection.schedule')} items={inspection.schedule} testId="inspection-schedule" />
        </div>
    );
}

/**
 * The preview drawer: the larger graph, what the template asks on the first run (inputs and secrets, each required or
 * optional, secrets with whether the vault has them), its inspection and "Use template". An imported template never
 * used shows its inspection first and is used with "I have read this, use it".
 */
export function TemplatePreview({ template, busy, onClose, onUse }: TemplatePreviewProps) {
    const [inspection, setInspection] = useState<TemplateInspection>();
    const [secrets, setSecrets] = useState<SecretPresence[]>([]);
    const [error, setError] = useState<string>();
    const id = template?.id;
    const secretNames = template?.needs.secrets.join(',') ?? '';

    useEffect(() => {
        setInspection(undefined);
        setError(undefined);
        if (!id) return;
        let alive = true;
        templatesApi.get(id).then(answer => { if (alive) setInspection(answer.inspection); }, failure => { if (alive) setError(errorText(failure)); });
        return () => { alive = false; };
    }, [id]);

    useEffect(() => {
        setSecrets([]);
        if (!secretNames) return;
        let alive = true;
        api().secrets(secretNames.split(',')).then(answer => { if (alive) setSecrets(answer.secrets); }, () => undefined);
        return () => { alive = false; };
    }, [secretNames]);

    const firstUse = template ? !template.inspected : false;
    const inspectionBlock = error ? <p className="fs-field__error" role="alert">{t('templates.inspection.failed', { error })}</p>
        : inspection ? <Inspection inspection={inspection} /> : <p role="status" className="fs-hint">{t('templates.loading')}</p>;

    return (
        <Dialog.Root open={Boolean(template)} onOpenChange={open => { if (!open) onClose(); }}>
            <Dialog.Portal>
                <Dialog.Overlay className="fs-tpl-overlay" />
                <Dialog.Content className="fs-tpl-drawer" data-testid="template-preview" aria-describedby={undefined}>
                    {template ? (
                        <>
                            <div className="fs-tpl-drawer__head">
                                <span className="fs-tpl-card__icon"><Icon name={templateIcon(template)} size={16} /></span>
                                <div className="fs-tpl-card__titles">
                                    <Dialog.Title className="fs-tpl-drawer__title">{template.name}</Dialog.Title>
                                    <div className="fs-tpl-card__by">{originLine(template)}</div>
                                </div>
                                <Dialog.Close asChild>
                                    <Button variant="ghost" icon="x" iconOnly aria-label={t('templates.preview.close')} />
                                </Dialog.Close>
                            </div>
                            <div className="fs-tpl-drawer__body">
                                {firstUse ? (
                                    <section className="fs-tpl-first" data-testid="template-first-use" aria-labelledby="fs-tpl-first-title">
                                        <h3 id="fs-tpl-first-title" className="fs-tpl-first__title"><Icon name="shield" size={14} />{t('templates.preview.firstUseTitle')}</h3>
                                        <p className="fs-tpl-first__text">{t('templates.preview.firstUseText')}</p>
                                        {inspectionBlock}
                                    </section>
                                ) : null}
                                {template.description ? <p className="fs-tpl-card__desc">{template.description}</p> : null}
                                <section className="fs-tpl-drawer__section">
                                    <span className="fs-label">{t('templates.preview.graph')}</span>
                                    <div className="fs-tpl-schema fs-tpl-schema--large"><GraphPreview graph={template.graph} large /></div>
                                </section>
                                <section className="fs-tpl-drawer__section">
                                    <span className="fs-label">{t('templates.preview.asks')}</span>
                                    {template.needs.inputs.length || template.needs.secrets.length ? (
                                        <ul className="fs-tpl-ask" data-testid="template-asks">
                                            {template.needs.inputs.map(input => (
                                                <li key={`input-${input.name}`}>
                                                    <Icon name="upload" size={14} />
                                                    <div className="fs-tpl-ask__name">{input.name}</div>
                                                    <Pill>{input.required ? t('templates.preview.required') : t('templates.preview.optional')}</Pill>
                                                </li>
                                            ))}
                                            {template.needs.secrets.map(name => {
                                                const present = secrets.find(item => item.name === name)?.present;
                                                return (
                                                    <li key={`secret-${name}`}>
                                                        <Icon name="key" size={14} />
                                                        <div className="fs-tpl-ask__name mono">{name}</div>
                                                        <span className="fs-tpl-ask__pills">
                                                            <Pill>{t('templates.preview.required')}</Pill>
                                                            <Pill tone={present ? 'green' : 'amber'}>{present ? t('templates.preview.inVault') : t('templates.preview.missing')}</Pill>
                                                        </span>
                                                    </li>
                                                );
                                            })}
                                        </ul>
                                    ) : <p className="fs-hint">{t('templates.preview.asksNothing')}</p>}
                                </section>
                                <section className="fs-tpl-drawer__section">
                                    <span className="fs-label">{t('templates.preview.needs')}</span>
                                    <NeedBadges needs={template.needs} />
                                </section>
                                {!firstUse ? (
                                    <section className="fs-tpl-drawer__section">
                                        <span className="fs-label">{t('templates.preview.inspection')}</span>
                                        {inspectionBlock}
                                    </section>
                                ) : null}
                            </div>
                            <div className="fs-tpl-drawer__foot">
                                <Dialog.Close asChild><Button>{t('templates.preview.close')}</Button></Dialog.Close>
                                {firstUse ? (
                                    <Button variant="primary" icon="check" disabled={busy || !inspection} data-testid="template-confirm-use" onClick={() => onUse(template, true)}>{t('templates.preview.confirmUse')}</Button>
                                ) : (
                                    <Button variant="primary" icon="plus" disabled={busy} data-testid="template-preview-use" onClick={() => onUse(template, false)}>{t('templates.use')}</Button>
                                )}
                            </div>
                        </>
                    ) : null}
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}
