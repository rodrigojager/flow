import type { FlowStudioGraph, TemplateListing } from '../../api/client';
import { navigate } from '../../app/router';
import { Button, Pill } from '../../design';
import { t } from '../../i18n';
import { openDraftInEditor } from './editor-draft';
import { InputKindPill } from './InputKindPill';

/**
 * The shipped templates of `GET /api/templates` (personal ones stay on the Templates screen, linked from here);
 * "Use template" opens a copy in the editor as an unsaved draft.
 */
export function TemplateCards({ templates }: { templates: TemplateListing[] | undefined }) {
    const shipped = templates?.filter(template => template.origin === undefined || template.origin === 'shipped');
    if (!shipped?.length) return null;
    return (
        <section className="fs-section" aria-labelledby="home-templates-title">
            <div className="fs-screen__head">
                <h2 id="home-templates-title" className="fs-section__title">{t('home.templates.title')}</h2>
                <span className="fs-grow" />
                <Button size="sm" variant="ghost" icon="grid" data-testid="home-browse-templates" onClick={() => navigate('/templates')}>{t('templates.home.browse')}</Button>
            </div>
            <ul className="fs-home-templates" data-testid="template-cards">
                {shipped.map(template => {
                    const graph = template.graph as FlowStudioGraph | undefined;
                    return (
                        <li key={template.id} className="fs-home-template" data-testid={`template-${template.id}`}>
                            <h3 className="fs-home-template__name">{template.name ?? template.id}</h3>
                            <p className="fs-home-template__description">{template.description}</p>
                            <div className="fs-home-template__foot">
                                {typeof template.inputKind === 'string' ? <InputKindPill kind={template.inputKind} /> : null}
                                {template.scheduled === true ? <Pill tone="blue" icon="clock">{t('home.trigger.scheduled')}</Pill> : null}
                                <span className="fs-grow" />
                                <Button
                                    size="sm"
                                    disabled={!graph}
                                    aria-label={t('home.templates.useNamed', { name: template.name ?? template.id })}
                                    onClick={() => graph && openDraftInEditor({ graph, origin: 'template', templateId: template.id })}
                                >
                                    {t('home.templates.use')}
                                </Button>
                            </div>
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}
