import type { FlowStudioGraph } from 'flow-studio-shared';
import { api } from '../../app/session';

/** What a template asks for before its first run; mirrors `FlowTemplateNeeds` of the CLI's templates feature. */
export interface TemplateNeeds {
    schedule: boolean;
    inputs: Array<{ name: string; required: boolean }>;
    secrets: string[];
    connectors: string[];
}

/** Everything a template would run, call, start, ask for or bring; mirrors `FlowTemplateInspection`. */
export interface TemplateInspection {
    commands: string[];
    hosts: string[];
    connectors: Array<{ id: string; command: string }>;
    secrets: string[];
    files: string[];
    schedule: string[];
}

export type TemplateOrigin = 'shipped' | 'saved' | 'imported';

/** One template as `GET /api/templates` lists it (the CLI's `templateListing`, from `FlowTemplateManifest`). */
export interface TemplateSummary {
    id: string;
    name: string;
    description: string;
    tags: string[];
    icon: string;
    origin: TemplateOrigin;
    /** The workspace graph it was saved from, or the file name or link it was imported from. */
    source?: string;
    createdAt: string;
    inputKind?: string;
    scheduled?: boolean;
    graph: FlowStudioGraph;
    needs: TemplateNeeds;
    /** False for an imported template whose inspection was never confirmed. */
    inspected: boolean;
}

export interface TemplateDetails {
    ok: boolean;
    template: TemplateSummary;
    inspection: TemplateInspection;
    files?: Array<{ path: string; size: number }>;
}

/** What can go along with a graph saved as a template. */
export interface TemplateCandidates {
    ok: boolean;
    files: Array<{ path: string; referenced: boolean }>;
    presets: string[];
    connectors: string[];
}

export interface SaveTemplateRequest {
    graph: FlowStudioGraph;
    graphPath?: string;
    name: string;
    description?: string;
    icon?: string;
    tags?: string[];
    files?: string[];
    presets?: string[];
    connectors?: string[];
}

export interface TemplateUse {
    ok: boolean;
    graph: FlowStudioGraph;
    needs: TemplateNeeds;
    files: Array<{ path: string; exists: boolean }>;
}

const path = (id: string, action?: string) => `/api/templates/${encodeURIComponent(id)}${action ? `/${action}` : ''}`;

/** Routes of the `templates` feature of the CLI (`flow-studio-cli/src/features/templates/routes.ts`). */
export const templatesApi = {
    /** The shipped templates, then the personal library. */
    list: () => api().request<{ ok: boolean; templates: TemplateSummary[] }>('GET', '/api/templates'),
    /** One template with its inspection. */
    get: (id: string) => api().request<TemplateDetails>('GET', path(id)),
    /** Files, presets and connectors that can go along with a graph saved as a template. */
    candidates: (body: { graph: FlowStudioGraph; graphPath?: string }) => api().request<TemplateCandidates>('POST', '/api/templates/candidates', { body }),
    save: (body: SaveTemplateRequest) => api().request<TemplateDetails>('POST', '/api/templates', { body }),
    rename: (id: string, name: string) => api().request<TemplateDetails>('PATCH', path(id), { body: { name } }),
    remove: (id: string) => api().request<{ ok: boolean; id: string }>('DELETE', path(id)),
    /** The draft of a template; an imported one never used needs `inspected` (its inspection was read). */
    use: (id: string, inspected?: boolean) => api().request<TemplateUse>('POST', path(id, 'use'), { body: inspected ? { inspected: true } : {} }),
    /** Writes the template's files into the workspace; an existing file is replaced only when listed in `replace`. */
    writeFiles: (id: string, replace?: string[]) => api().request<{ ok: boolean; written: string[]; conflicts: string[] }>('POST', path(id, 'files'), { body: replace?.length ? { replace } : {} }),
    /** The template as a `.flow-template.zip` package. */
    exportZip: async (id: string): Promise<Blob> => (await api().requestRaw('GET', path(id, 'export'))).blob(),
    /** Imports an uploaded package; nothing runs and nothing is written into the workspace. */
    importFile: async (file: File): Promise<TemplateDetails> => {
        const response = await api().requestRaw('POST', '/api/templates/import', { query: { name: file.name }, body: file, headers: { 'Content-Type': 'application/zip' } });
        return response.json() as Promise<TemplateDetails>;
    },
    /** Imports a package the server downloads from an https link. */
    importLink: (url: string) => api().request<TemplateDetails>('POST', '/api/templates/import', { body: { url } })
};
