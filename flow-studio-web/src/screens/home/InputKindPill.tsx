import { Pill, type PillTone } from '../../design';
import type { IconName } from '../../design';
import { t } from '../../i18n';

const LOOK: Record<string, { tone: PillTone; icon: IconName }> = {
    'one-click': { tone: 'green', icon: 'zap' },
    prompt: { tone: 'violet', icon: 'message' },
    form: { tone: 'amber', icon: 'form' }
};

/** What a run of the flow asks for: nothing (one click), a prompt or a form. */
export function InputKindPill({ kind }: { kind: string }) {
    const look = LOOK[kind] ?? { tone: 'neutral' as const, icon: 'zap' as const };
    return <Pill tone={look.tone} icon={look.icon}>{t(`home.inputKind.${kind in LOOK ? kind : 'one-click'}`)}</Pill>;
}
