import { promises as fs } from 'node:fs';
import path from 'node:path';
import { t } from '@cybervinci/flow-shared';

/** A saved input of one graph. Workspace data, not GraphSpec: it may hold personal content. */
export interface FlowInputPreset {
    name: string;
    values: Record<string, unknown>;
    createdAt: string;
}

interface FlowPresetFile {
    presets: FlowInputPreset[];
}

const GRAPH_ID = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,127}$/;
const PRESET_NAME_MAX_LENGTH = 128;

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function isPresetGraphId(graphId: string): boolean {
    return GRAPH_ID.test(graphId) && !graphId.includes('..');
}

export function assertPresetName(name: unknown): asserts name is string {
    if (typeof name !== 'string' || !name.trim() || name.length > PRESET_NAME_MAX_LENGTH) throw new Error(t('input.presetName'));
}

/** `.flow-studio/presets/<graphId>.json` of the workspace. */
export function presetFilePath(workspaceRoot: string, graphId: string): string {
    if (!isPresetGraphId(graphId)) throw new Error(t('input.graphId', { graphId }));
    return path.join(path.resolve(workspaceRoot), '.flow-studio', 'presets', `${graphId.replace(/:/g, '_')}.json`);
}

export async function listPresets(workspaceRoot: string, graphId: string): Promise<FlowInputPreset[]> {
    let raw: string;
    try {
        raw = await fs.readFile(presetFilePath(workspaceRoot, graphId), 'utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
    }
    const parsed = JSON.parse(raw) as Partial<FlowPresetFile>;
    return (Array.isArray(parsed.presets) ? parsed.presets : [])
        .filter((preset): preset is FlowInputPreset => isRecord(preset) && typeof preset.name === 'string' && isRecord(preset.values));
}

export async function findPreset(workspaceRoot: string, graphId: string, name: string): Promise<FlowInputPreset | undefined> {
    return (await listPresets(workspaceRoot, graphId)).find(preset => preset.name === name);
}

async function writePresets(workspaceRoot: string, graphId: string, presets: FlowInputPreset[]): Promise<void> {
    const file = presetFilePath(workspaceRoot, graphId);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify({ presets } satisfies FlowPresetFile, null, 2)}\n`, 'utf8');
    await fs.rename(temporary, file);
}

/** Saves or replaces the preset with this name; keeps the original creation time when replacing. */
export async function savePreset(workspaceRoot: string, graphId: string, name: unknown, values: unknown): Promise<FlowInputPreset> {
    assertPresetName(name);
    if (!isRecord(values)) throw new Error(t('input.presetValues'));
    const presets = await listPresets(workspaceRoot, graphId);
    const existing = presets.find(preset => preset.name === name);
    const preset: FlowInputPreset = { name, values, createdAt: existing?.createdAt || new Date().toISOString() };
    await writePresets(workspaceRoot, graphId, [...presets.filter(item => item.name !== name), preset]);
    return preset;
}

/** Resolves false when no preset had this name. */
export async function deletePreset(workspaceRoot: string, graphId: string, name: unknown): Promise<boolean> {
    assertPresetName(name);
    const presets = await listPresets(workspaceRoot, graphId);
    const remaining = presets.filter(preset => preset.name !== name);
    if (remaining.length === presets.length) return false;
    await writePresets(workspaceRoot, graphId, remaining);
    return true;
}
