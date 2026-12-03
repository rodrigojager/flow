import { useEffect, useRef, useState } from 'react';
import { Button, Icon, ICON_PATHS, Pill, type IconName } from '../../design';
import { t } from '../../i18n';
import { GraphPreview } from './GraphPreview';
import type { TemplateNeeds, TemplateSummary } from './templates-api';

/** The template's icon when it is a name of the Studio icon set, else the default one. */
export function templateIcon(template: TemplateSummary): IconName {
    return Object.prototype.hasOwnProperty.call(ICON_PATHS, template.icon) ? (template.icon as IconName) : 'sparkles';
}

/** "Shipped with Flow · 6 steps", "Saved from "flow.graph.json" · <date>", "Imported from <file or link> · <date>". */
export function originLine(template: TemplateSummary): string {
    const steps = template.graph.nodes.length;
    if (template.origin === 'shipped') return t('templates.origin.shipped', { steps });
    const date = new Date(template.createdAt).toLocaleDateString();
    if (template.origin === 'imported') return t('templates.origin.imported', { source: template.source ?? '', date });
    return template.source ? t('templates.origin.savedFrom', { source: template.source, date }) : t('templates.origin.saved', { date });
}

/** Badges of what a template needs: a schedule, the Entry's inputs, secrets by name and connectors. */
export function NeedBadges({ needs }: { needs: TemplateNeeds }) {
    const empty = !needs.schedule && !needs.inputs.length && !needs.secrets.length && !needs.connectors.length;
    return (
        <div className="fs-tpl-needs" role="list" aria-label={t('templates.needs.aria')} data-testid="template-needs">
            {empty ? <span role="listitem"><Pill>{t('templates.needs.nothing')}</Pill></span> : null}
            {needs.schedule ? <span role="listitem"><Pill tone="blue" icon="clock">{t('templates.needs.schedule')}</Pill></span> : null}
            {needs.inputs.map(input => <span role="listitem" key={`input-${input.name}`}><Pill tone="green" icon="upload">{input.name}</Pill></span>)}
            {needs.secrets.map(secret => <span role="listitem" key={`secret-${secret}`}><Pill tone="amber" icon="key"><span className="mono">{secret}</span></Pill></span>)}
            {needs.connectors.map(connector => <span role="listitem" key={`connector-${connector}`}><Pill tone="violet" icon="plug">{connector}</Pill></span>)}
        </div>
    );
}

export interface TemplateCardProps {
    template: TemplateSummary;
    busy: boolean;
    onPreview(): void;
    onUse(): void;
    onExport(): void;
    onRename(name: string): void;
    onDelete(): void;
}

/**
 * One template: icon, name, origin line, description, needs, a small graph, Preview and "Use template". A personal
 * template has a menu with Rename, Export and Delete (Delete after a confirmation in the card); a shipped one, Export.
 */
export function TemplateCard({ template, busy, onPreview, onUse, onExport, onRename, onDelete }: TemplateCardProps) {
    const personal = template.origin !== 'shipped';
    const [menuOpen, setMenuOpen] = useState(false);
    const [renaming, setRenaming] = useState<string>();
    const [confirming, setConfirming] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);
    const menuButton = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!menuOpen) return;
        menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
        const close = (event: MouseEvent) => { if (!menuRef.current?.contains(event.target as Node) && event.target !== menuButton.current) setMenuOpen(false); };
        document.addEventListener('mousedown', close);
        return () => document.removeEventListener('mousedown', close);
    }, [menuOpen]);

    const pick = (action: () => void) => {
        setMenuOpen(false);
        action();
    };

    return (
        <li className="fs-tpl-card" data-testid={`template-card-${template.id}`} data-origin={template.origin}>
            <div className="fs-tpl-card__head">
                <span className="fs-tpl-card__icon"><Icon name={templateIcon(template)} size={16} /></span>
                <div className="fs-tpl-card__titles">
                    <h3 className="fs-tpl-card__name">{template.name}</h3>
                    <div className="fs-tpl-card__by">{originLine(template)}</div>
                </div>
                <button
                    ref={menuButton}
                    type="button"
                    className="fs-btn fs-btn--ghost fs-btn--sm fs-btn--icon"
                    aria-label={t('templates.card.menu', { name: template.name })}
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    data-testid="template-menu"
                    onClick={() => setMenuOpen(!menuOpen)}
                >
                    <Icon name="more" />
                </button>
                {menuOpen ? (
                    <div
                        ref={menuRef}
                        className="fs-tpl-menu"
                        role="menu"
                        aria-label={t('templates.card.menu', { name: template.name })}
                        onKeyDown={event => {
                            if (event.key === 'Escape') { event.stopPropagation(); setMenuOpen(false); menuButton.current?.focus(); }
                        }}
                    >
                        {personal ? (
                            <button type="button" role="menuitem" onClick={() => pick(() => setRenaming(template.name))}><Icon name="pencil" size={13} />{t('templates.card.rename')}</button>
                        ) : null}
                        <button type="button" role="menuitem" onClick={() => pick(onExport)}><Icon name="upload" size={13} />{t('templates.card.export')}</button>
                        {personal ? (
                            <button type="button" role="menuitem" className="fs-tpl-danger" onClick={() => pick(() => setConfirming(true))}><Icon name="trash" size={13} />{t('templates.card.delete')}</button>
                        ) : null}
                    </div>
                ) : null}
            </div>
            {renaming !== undefined ? (
                <form
                    className="fs-tpl-inline"
                    data-testid="template-rename"
                    onSubmit={event => {
                        event.preventDefault();
                        if (!renaming.trim()) return;
                        onRename(renaming.trim());
                        setRenaming(undefined);
                    }}
                >
                    <input className="fs-input" aria-label={t('templates.card.newName')} value={renaming} maxLength={80} autoFocus onChange={event => setRenaming(event.target.value)} />
                    <Button size="sm" type="submit" variant="primary" disabled={busy || !renaming.trim()}>{t('templates.card.renameSave')}</Button>
                    <Button size="sm" onClick={() => setRenaming(undefined)}>{t('templates.cancel')}</Button>
                </form>
            ) : null}
            {confirming ? (
                <div className="fs-tpl-inline fs-tpl-inline--danger" role="group" aria-label={t('templates.card.confirmDelete', { name: template.name })} data-testid="template-delete-confirm">
                    <span>{t('templates.card.confirmDelete', { name: template.name })}</span>
                    <Button size="sm" variant="danger" icon="trash" disabled={busy} onClick={() => { setConfirming(false); onDelete(); }}>{t('templates.card.deleteYes')}</Button>
                    <Button size="sm" onClick={() => setConfirming(false)}>{t('templates.cancel')}</Button>
                </div>
            ) : null}
            <p className="fs-tpl-card__desc">{template.description}</p>
            <NeedBadges needs={template.needs} />
            <div className="fs-tpl-schema"><GraphPreview graph={template.graph} /></div>
            <div className="fs-tpl-card__foot">
                {!template.inspected ? <Pill tone="amber" icon="shield">{t('templates.card.notInspected')}</Pill> : null}
                <span className="fs-grow" />
                <Button size="sm" icon="eye" aria-label={t('templates.card.previewNamed', { name: template.name })} onClick={onPreview}>{t('templates.card.preview')}</Button>
                <Button size="sm" variant="primary" disabled={busy} aria-label={t('templates.card.useNamed', { name: template.name })} onClick={onUse}>{t('templates.use')}</Button>
            </div>
        </li>
    );
}
