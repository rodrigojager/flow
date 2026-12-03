import type { FlowStudioGraph, TemplateListing } from '../../api/client';
import { Button, Pill } from '../../design';
import { t } from '../../i18n';
import { openDraftInEditor } from './editor-draft';
import { InputKindPill } from './InputKindPill';

/** The shipped templates (`GET /api/templates`); "Use template" opens a copy in the editor as an unsaved draft. */
export function TemplateCards({ templates }: { templates: TemplateListing[] | undefined }) {
    if (!templates?.length) return null;
    return (
        <section className="fs-section" aria-labelledby="home-templates-title">
            <h2 id="home-templates-title" className="fs-section__title">{t('home.templates.title')}</h2>
            <ul className="fs-home-templates" data-testid="template-cards">
                {templates.map(template => {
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
