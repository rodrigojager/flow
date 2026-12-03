import { FLOW_STUDIO_CORE_NODE_TYPES } from '../types';
import type { FlowStudioBlockHandler, FlowStudioNodeType } from '../types';
import { httpBlock } from './http';
import { rssBlock } from './rss';
import { storeBlock } from './store';
import { chartBlock } from './chart';
import { notifyBlock } from './notify';
import { dialogBlock } from './dialog';
import { mcpBlock } from './mcp';

/** Every node type outside the engine core, one module each (ADR-0009). */
export const BLOCK_HANDLERS: readonly FlowStudioBlockHandler[] = [
    httpBlock, rssBlock, storeBlock, chartBlock, notifyBlock, dialogBlock, mcpBlock
];

/** Core node types plus the registered block types, in palette order. */
export const FLOW_STUDIO_NODE_TYPES: readonly FlowStudioNodeType[] = [
    ...FLOW_STUDIO_CORE_NODE_TYPES, ...BLOCK_HANDLERS.map(handler => handler.type)
];

const handlerByType = new Map<string, FlowStudioBlockHandler>(BLOCK_HANDLERS.map(handler => [handler.type, handler]));

export function blockHandlerFor(type: string): FlowStudioBlockHandler | undefined {
    return handlerByType.get(type);
}

export { validateBlockConfig } from './common';
export { aggregateChartRows, FLOW_STUDIO_CHART_DEFAULT_SIZE, type FlowStudioChartPoint } from './chart';
export { FLOW_STUDIO_COLLECTION_NAME, matchesRuleSet, storeItemKey } from './store';
export { MCP_SERVER_ID, mcpPermission, simulatedMcpResult } from './mcp';
export { DIALOG_CONFIG_SCHEMA, dialogFileUrl, resolveDialogConfig, resolveDialogViewers, type FlowDialogViewer } from './dialog';
