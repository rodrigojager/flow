import { FLOW_STUDIO_CORE_NODE_TYPES } from '../types';
import type { FlowStudioBlockHandler, FlowStudioNodeType } from '../types';
import { httpBlock } from './http';
import { rssBlock } from './rss';
import { storeBlock } from './store';
import { chartBlock } from './chart';
import { notifyBlock } from './notify';
import { dialogBlock } from './dialog';
import { mcpBlock } from './mcp';
import { panelBlock } from './panel';
import { documentsBlock } from './documents';
import { extractBlock } from './extract';
import { generateDocumentBlock } from './generate-document';
import { knowledgeBlock } from './knowledge';
import { databaseBlock } from './database';

/** Every node type outside the engine core, one module each (ADR-0009). */
export const BLOCK_HANDLERS: readonly FlowStudioBlockHandler[] = [
    httpBlock, rssBlock, storeBlock, chartBlock, notifyBlock, dialogBlock, mcpBlock,
    panelBlock, documentsBlock, extractBlock, generateDocumentBlock, knowledgeBlock, databaseBlock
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
export { defaultConversionTarget, documentConversionSupported, documentFormatOf, documentPathProblem } from './documents';
export { KNOWLEDGE_DEFAULT_LIMIT, KNOWLEDGE_INDEX_NAME, KNOWLEDGE_MAX_LIMIT } from './knowledge';
export { classifyStatement, DATABASE_DEFAULT_ROW_LIMIT, DATABASE_MAX_ROW_LIMIT, DATABASE_PARAM_NAME, databaseStatementProblem, scanSql, type FlowSqlSegment } from './database';
export { documentSheets, fillDocumentTemplate, type FlowGeneratedSheet, type FlowSheetSource } from './generate-document';
export { DIALOG_CONFIG_SCHEMA, dialogFileUrl, resolveDialogConfig, resolveDialogViewers, type FlowDialogViewer } from './dialog';
