import type * as Cheerio from 'cheerio';
import type * as FastXmlParser from 'fast-xml-parser';
import { t, type FlowStudioRssItem, type FlowStudioRssService } from 'flow-studio-shared';
import { fetchWithRetries, pageText } from './http-service';

const FEED_TYPES = /application\/(rss|atom)\+xml|application\/rdf\+xml|application\/xml|text\/xml/i;

let feedParser: FastXmlParser.XMLParser | undefined;

/** The feed parser, created on the first feed read so that starting the CLI does not load fast-xml-parser. */
function parser(): FastXmlParser.XMLParser {
    if (!feedParser) {
        const { XMLParser } = require('fast-xml-parser') as typeof FastXmlParser;
        feedParser = new XMLParser({
            ignoreAttributes: false,
            attributeNamePrefix: '@_',
            textNodeName: '#text',
            processEntities: true,
            htmlEntities: true,
            isArray: name => name === 'item' || name === 'entry' || name === 'link'
        });
    }
    return feedParser;
}

type XmlNode = Record<string, unknown>;

const isNode = (value: unknown): value is XmlNode => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function text(value: unknown): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (Array.isArray(value)) return text(value[0]);
    if (isNode(value)) return text(value['#text'] ?? value.name);
    const result = String(value).trim();
    return result || undefined;
}

function isoDate(value: unknown): string | undefined {
    const raw = text(value);
    if (!raw) return undefined;
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

function plain(value: unknown): string | undefined {
    const raw = text(value);
    if (!raw) return undefined;
    return /</.test(raw) ? pageText(raw) || undefined : raw.replace(/\s+/g, ' ');
}

function atomLink(value: unknown): string | undefined {
    const links = (Array.isArray(value) ? value : [value]).filter(isNode);
    const chosen = links.find(link => !link['@_rel'] || link['@_rel'] === 'alternate') || links[0];
    return chosen ? text(chosen['@_href']) : text(value);
}

function compact(item: FlowStudioRssItem): FlowStudioRssItem {
    return Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined)) as unknown as FlowStudioRssItem;
}

/** Items of an RSS 2.0, RSS 1.0 (RDF) or Atom document; undefined when the document is not a feed. */
export function parseFeed(xml: string, source: string): FlowStudioRssItem[] | undefined {
    let document: XmlNode;
    try {
        document = parser().parse(xml) as XmlNode;
    } catch {
        return undefined;
    }
    const rss = document.rss;
    const rdf = document['rdf:RDF'];
    if (isNode(rss) || isNode(rdf)) {
        const items = isNode(rss) ? (isNode(rss.channel) ? rss.channel.item : undefined) : (rdf as XmlNode).item;
        return ((items as unknown[]) || []).filter(isNode).map(item => compact({
            title: plain(item.title) || '',
            link: text(item.link) || text(item.guid) || '',
            published: isoDate(item.pubDate ?? item['dc:date']),
            summary: plain(item.description ?? item['content:encoded']),
            source,
            author: text(item.author ?? item['dc:creator'])
        }));
    }
    const feed = document.feed;
    if (isNode(feed)) {
        return ((feed.entry as unknown[]) || []).filter(isNode).map(entry => compact({
            title: plain(entry.title) || '',
            link: atomLink(entry.link) || '',
            published: isoDate(entry.published ?? entry.updated),
            summary: plain(entry.summary ?? entry.content),
            source,
            author: text(isNode(entry.author) ? entry.author.name : entry.author)
        }));
    }
    return undefined;
}

/** Feed addresses an HTML page announces with `<link rel="alternate">`, made absolute. */
export function discoverFeeds(html: string, pageUrl: string): string[] {
    const $ = (require('cheerio') as typeof Cheerio).load(html);
    return $('link[rel~="alternate"]').toArray()
        .filter(element => FEED_TYPES.test($(element).attr('type') || ''))
        .map(element => $(element).attr('href'))
        .filter((href): href is string => Boolean(href))
        .map(href => new URL(href, pageUrl).toString());
}

/**
 * `FlowStudioRssService` on `fetch` and `fast-xml-parser`. Each feed's items carry the configured address as
 * `source` (also when discovered), newest first, cut to `maxItems` per feed. Discovery follows only feeds on the
 * same host as the page, because the node's host allowlist was checked for the page address alone.
 */
export class FlowStudioFetchRssService implements FlowStudioRssService {
    async read(feeds: string[], options: { maxItems?: number; discover?: boolean }, signal: AbortSignal): Promise<FlowStudioRssItem[]> {
        const all: FlowStudioRssItem[] = [];
        for (const feed of feeds) {
            const items = (await this.readFeed(feed, options.discover === true, signal))
                .sort((left, right) => (Date.parse(right.published || '') || 0) - (Date.parse(left.published || '') || 0));
            all.push(...(options.maxItems ? items.slice(0, options.maxItems) : items));
        }
        return all;
    }

    private async readFeed(feed: string, discover: boolean, signal: AbortSignal): Promise<FlowStudioRssItem[]> {
        const body = await this.fetchText(feed, signal);
        const items = parseFeed(body, feed);
        if (items) return items;
        if (discover) {
            const host = new URL(feed).host;
            const found = discoverFeeds(body, feed).find(candidate => new URL(candidate).host === host);
            if (found) {
                const discovered = parseFeed(await this.fetchText(found, signal), feed);
                if (discovered) return discovered;
            }
        }
        throw new Error(t('http-rss.notAFeed', { url: feed }));
    }

    private async fetchText(url: string, signal: AbortSignal): Promise<string> {
        const response = await fetchWithRetries(url, { method: 'GET', headers: { accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.8' } }, { retries: 1, retryDelayMs: 500 }, signal);
        const body = await response.text();
        if (response.status >= 400) throw new Error(t('http-rss.feedFailed', { url, status: response.status }));
        return body;
    }
}
