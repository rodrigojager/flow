/** A plain object: not null and not an array. The one copy for the shared package and the CLI. */
export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
