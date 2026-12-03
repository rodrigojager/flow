/**
 * The Entry fields of a graph, read the same way as `entryFields` and `flowStudioInputKind` of the shared package
 * (`flow-studio-shared/src/input-schema.ts`). The shared module pulls Ajv and the engine's i18n, so the Studio keeps
 * this small read-only copy; the server stays the authority and validates every run request.
 */
import type { FlowStudioGraph } from '../../api/client';

export type EntryWidget = 'text' | 'textarea' | 'file' | 'date' | 'date-time' | 'uri' | 'number' | 'integer' | 'boolean' | 'select' | 'multiselect';

export interface EntryField {
    name: string;
    label: string;
    help?: string;
    required: boolean;
    defaultValue: unknown;
    widget: EntryWidget;
    options: string[];
    schema: Record<string, unknown>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function entrySchema(graph: FlowStudioGraph): Record<string, unknown> | undefined {
    const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
    const start = nodes.find(node => node.id === graph.start);
    const entry = start?.type === 'input' ? start : nodes.find(node => node.type === 'input');
    const schema = entry?.input?.schema;
    return isRecord(schema) ? schema : undefined;
}

function widgetOf(property: Record<string, unknown>): EntryWidget {
    const widget = property['x-flow-widget'];
    if (widget === 'textarea' || widget === 'file') return widget;
    if (Array.isArray(property.enum)) return 'select';
    if (property.type === 'array') return 'multiselect';
    if (property.type === 'number' || property.type === 'integer' || property.type === 'boolean') return property.type;
    if (property.format === 'date' || property.format === 'date-time' || property.format === 'uri') return property.format;
    return 'text';
}

function optionsOf(property: Record<string, unknown>): string[] {
    const list = Array.isArray(property.enum) ? property.enum : isRecord(property.items) && Array.isArray(property.items.enum) ? property.items.enum : [];
    return list.map(String);
}

/** The declared fields of the graph's Entry schema, in declaration order. */
export function entryFieldsOf(graph: FlowStudioGraph): EntryField[] {
    const schema = entrySchema(graph);
    if (!schema || !isRecord(schema.properties)) return [];
    const required = new Set(Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === 'string') : []);
    return Object.entries(schema.properties)
        .filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]))
        .map(([name, property]) => ({
            name,
            label: typeof property.title === 'string' && property.title ? property.title : name,
            help: typeof property.description === 'string' && property.description ? property.description : undefined,
            required: required.has(name),
            defaultValue: property.default,
            widget: widgetOf(property),
            options: optionsOf(property),
            schema: property
        }));
}

/** The one field a prompt flow asks for: the only long text without a default. */
export function promptFieldOf(fields: EntryField[]): EntryField | undefined {
    const open = fields.filter(field => field.defaultValue === undefined);
    return open.length === 1 && open[0].widget === 'textarea' ? open[0] : undefined;
}
