import type { Recipe } from '@jgenui/core';
import { jgenuiCatalog, jgenuiCore } from '../jgenui';
import type { FlowStudioDialogConfig } from '../types';

/**
 * A dialog as a jgenui recipe on jgenui's base catalog (`jgenui-base@0.1.0`, ADR-0003): its title, message, surface and
 * actions. Flow writes no catalog of its own; an action keeps `id`, `label`, `style` and `skipValidation`, while Flow's
 * routing (`next`, `decision`) stays in Flow.
 */
export function dialogRecipe(dialog: FlowStudioDialogConfig): Recipe {
    const { baseCatalog } = jgenuiCatalog();
    const surface = dialog.surface || { components: [] };
    return {
        jgenui: 1,
        kind: 'dialog',
        catalog: jgenuiCore().catalogRef(baseCatalog),
        title: dialog.title,
        ...(dialog.message !== undefined && dialog.message !== '' ? { message: dialog.message } : {}),
        surface: {
            components: (surface.components || []) as Recipe['surface']['components'],
            ...(surface.dataModel ? { dataModel: surface.dataModel } : {})
        },
        actions: (dialog.actions || []).map(action => ({
            id: action.id,
            label: action.label,
            ...(action.style ? { style: action.style } : {}),
            ...(action.skipValidation !== undefined ? { skipValidation: action.skipValidation } : {})
        }))
    };
}
