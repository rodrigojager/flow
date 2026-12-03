/**
 * Turns the dialog's declared surface into an A2UI v1.0 surface model (spike S5): `createSurface`,
 * `updateComponents` and `updateDataModel`, always against the Flow catalog. The answer's data is the data model
 * at submit time (`surface.dataModel.get('/')`).
 */
import { MessageProcessor, type SurfaceModel } from '@a2ui/web_core';
import type { ReactCatalogComponent } from '@a2ui/react';
import { FLOW_CATALOG_ID, flowDialogCatalog } from './catalog';

export interface BuiltSurface {
    surface?: SurfaceModel<ReactCatalogComponent>;
    /** Problems A2UI reported while building the surface (components outside the catalog, bad props). */
    problems: string[];
}

const SURFACE_ID = 'flow-dialog';

export function buildSurface(declared: { components?: unknown; dataModel?: unknown } | undefined): BuiltSurface {
    const components = Array.isArray(declared?.components) ? declared.components : [];
    if (!components.length) return { problems: [] };
    const processor = new MessageProcessor<ReactCatalogComponent>([flowDialogCatalog], undefined, { reportErrorsOnly: true });
    const dataModel = declared?.dataModel && typeof declared.dataModel === 'object' ? structuredClone(declared.dataModel) : {};
    const errors = processor.processMessagesWithErrors([
        { version: '1.0', createSurface: { surfaceId: SURFACE_ID, catalogId: FLOW_CATALOG_ID } },
        { version: '1.0', updateComponents: { surfaceId: SURFACE_ID, components } },
        { version: '1.0', updateDataModel: { surfaceId: SURFACE_ID, path: '/', value: dataModel } }
    ]);
    const surface = processor.model.surfacesMap.get(SURFACE_ID) as SurfaceModel<ReactCatalogComponent> | undefined;
    return { surface, problems: errors.map(error => describe(error)) };
}

function describe(error: unknown): string {
    if (error && typeof error === 'object') {
        const record = error as Record<string, unknown>;
        const inner = record.error && typeof record.error === 'object' ? (record.error as Record<string, unknown>) : record;
        if (typeof inner.message === 'string') return inner.message;
    }
    return String(error);
}

/** The answer data: the surface's whole data model. */
export function surfaceData(surface: SurfaceModel<ReactCatalogComponent> | undefined, fallback: unknown): Record<string, unknown> {
    const value = surface ? surface.dataModel.get('/') : fallback;
    return value && typeof value === 'object' && !Array.isArray(value) ? structuredClone(value as Record<string, unknown>) : {};
}
