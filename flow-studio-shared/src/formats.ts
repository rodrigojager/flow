/** Every `format` marker a file written by Flow carries. A marker names the kind of file and has no version (ADR-0007). */
export const FLOW_GRAPH_FORMAT = 'flow' as const;
export const FLOW_RUN_FORMAT = 'flow-run' as const;
export const FLOW_RUN_SUMMARY_FORMAT = 'flow-run-summary' as const;
export const FLOW_MEMORY_FORMAT = 'flow-memory' as const;
export const FLOW_PROVIDER_CATALOG_FORMAT = 'flow-provider-catalog' as const;
export const FLOW_TEMPLATE_FORMAT = 'flow-template' as const;
export const FLOW_MODEL_PROFILES_FORMAT = 'flow-model-profiles' as const;

export type FlowFormat =
    | typeof FLOW_GRAPH_FORMAT
    | typeof FLOW_RUN_FORMAT
    | typeof FLOW_RUN_SUMMARY_FORMAT
    | typeof FLOW_MEMORY_FORMAT
    | typeof FLOW_PROVIDER_CATALOG_FORMAT
    | typeof FLOW_TEMPLATE_FORMAT
    | typeof FLOW_MODEL_PROFILES_FORMAT;

/** True when `value` is an object whose `format` field is exactly `format`. */
export function hasFlowFormat(value: unknown, format: FlowFormat): boolean {
    return typeof value === 'object' && value !== null && !Array.isArray(value) && (value as { format?: unknown }).format === format;
}
