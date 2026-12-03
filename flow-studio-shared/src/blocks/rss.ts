import { registerMessages } from '../i18n';
import type { FlowStudioBlockHandler, FlowStudioNode, FlowStudioRssConfig, FlowStudioRssField, FlowStudioRssItem } from '../types';
import { validateBlockConfig } from './common';
import { assertNetworkUrl, shortDigest, validateNetworkUrl } from './http';
import { writeStatePath } from './store';

registerMessages('blocks', {
    en: { 'rss.summary': 'Reads RSS and Atom feeds' },
    'pt-BR': { 'rss.summary': 'Lê feeds RSS e Atom' }
});

export const RSS_CONFIG_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false, required: ['feeds', 'outputPath'],
    properties: {
        feeds: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
        maxItems: { type: 'integer', minimum: 1 },
        sinceLastRun: { type: 'boolean' },
        discover: { type: 'boolean' },
        fields: { type: 'array', items: { enum: ['title', 'link', 'published', 'summary', 'source', 'author'] }, uniqueItems: true },
        outputPath: { type: 'string', minLength: 1 }
    }
};

/** Last published time (ISO) per feed, as written to the data store's cursor of the node. */
export type FlowStudioRssCursor = Record<string, string>;

/** Data store cursor name of an RSS node: one per graph and node. */
export function rssCursorName(graphId: string, nodeId: string): string {
    return `rss:${graphId}:${nodeId}`;
}

/** The three fixed items of a simulated run. */
export const RSS_SIMULATED_ITEMS: readonly FlowStudioRssItem[] = [
    { title: 'Sample headline one', link: 'https://example.com/news/1', published: '2026-01-03T09:00:00.000Z', summary: 'First sample item.', source: 'https://example.com/feed.xml', author: 'Flow' },
    { title: 'Sample headline two', link: 'https://example.com/news/2', published: '2026-01-02T09:00:00.000Z', summary: 'Second sample item.', source: 'https://example.com/feed.xml', author: 'Flow' },
    { title: 'Sample headline three', link: 'https://example.com/news/3', published: '2026-01-01T09:00:00.000Z', summary: 'Third sample item.', source: 'https://example.com/feed.xml', author: 'Flow' }
];

const time = (item: FlowStudioRssItem): number => item.published ? Date.parse(item.published) || 0 : 0;

/**
 * Keeps the items newer than the feed's cursor time. Undated items pass only while the feed has no cursor,
 * since there is nothing to compare them with afterwards.
 */
export function newerThanCursor(items: FlowStudioRssItem[], cursor: FlowStudioRssCursor): FlowStudioRssItem[] {
    return items.filter(item => {
        const since = cursor[item.source];
        if (!since) return true;
        return Boolean(item.published) && time(item) > Date.parse(since);
    });
}

/** The cursor after a read: the newest published time per feed, never older than the previous one. */
export function advanceCursor(items: FlowStudioRssItem[], cursor: FlowStudioRssCursor): FlowStudioRssCursor {
    const next = { ...cursor };
    for (const item of items) {
        if (!item.published || !time(item)) continue;
        if (!next[item.source] || time(item) > Date.parse(next[item.source])) next[item.source] = new Date(time(item)).toISOString();
    }
    return next;
}

function project(item: FlowStudioRssItem, fields: FlowStudioRssField[] | undefined): Record<string, unknown> {
    if (!fields?.length) return { ...item };
    return Object.fromEntries(fields.filter(field => item[field] !== undefined).map(field => [field, item[field]]));
}

function readCursor(value: unknown): FlowStudioRssCursor {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

/**
 * RSS block (E3): reads RSS 2.0 and Atom feeds from allowed hosts through `FlowStudioRssService`; with `discover`
 * a site address is followed to its `<link rel="alternate">` feed. Items are sorted newest first and cut to
 * `maxItems`. `sinceLastRun` keeps the newest published time per feed in the data store cursor
 * `rssCursorName(graph, node)` and returns only newer items. Simulation without a service returns RSS_SIMULATED_ITEMS.
 */
export const rssBlock: FlowStudioBlockHandler = {
    type: 'rss',
    configKey: 'rss',
    configSchema: RSS_CONFIG_SCHEMA,
    effect: 'network',
    authoring: {
        summary: 'RSS: reads RSS 2.0 or Atom feeds from allowed hosts (permissions.networkHosts, plus allow "tool:network"); discover finds the feed of a site address; sinceLastRun keeps only items newer than the last run; items have title, link, published, summary, source and author.',
        example: { feeds: ['https://example.com/feed.xml'], maxItems: 20, sinceLastRun: true, outputPath: 'news.items' }
    },
    validate(node, issue, graph) {
        validateBlockConfig(rssBlock, node, issue);
        const feeds = node.rss?.feeds;
        if (!Array.isArray(feeds)) return;
        feeds.forEach((feed, index) => {
            if (typeof feed === 'string') validateNetworkUrl('rss', node, graph, feed, `rss.feeds.${index}`, issue);
        });
    },
    async execute(node: FlowStudioNode, context, runtime) {
        const config = node.rss as FlowStudioRssConfig;
        const service = runtime.services.rss;
        const data = runtime.services.data;
        if (!service && !runtime.simulation) throw new Error(runtime.t('blocks.serviceMissing', { type: 'rss', service: 'rss' }));
        const useCursor = config.sinceLastRun === true && Boolean(service);
        if (useCursor && !data) throw new Error(runtime.t('blocks.serviceMissing', { type: 'rss', service: 'data' }));
        const feeds = config.feeds.map(feed => runtime.resolveTemplate(feed, context));
        for (const feed of feeds) assertNetworkUrl('rss', node, runtime, feed);
        await runtime.authorize('tool:network');
        const cursorName = rssCursorName(runtime.graph.id, node.id);
        const cursor = useCursor ? readCursor(await data!.getCursor(cursorName)) : {};
        const read = await runtime.withEffect(
            'network',
            `rss:${runtime.runId}:${node.id}:${shortDigest({ feeds, maxItems: config.maxItems, discover: config.discover, cursor })}`,
            async () => service ? service.read(feeds, { maxItems: config.maxItems, discover: config.discover }, runtime.signal) : [...RSS_SIMULATED_ITEMS]
        );
        const fresh = useCursor ? newerThanCursor(read, cursor) : read;
        const items = [...fresh].sort((left, right) => time(right) - time(left)).slice(0, config.maxItems || undefined);
        if (useCursor) await data!.setCursor(cursorName, advanceCursor(read, cursor));
        return { context: writeStatePath(context, config.outputPath, items.map(item => project(item, config.fields))) };
    }
};
