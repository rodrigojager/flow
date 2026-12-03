import type { FlowFeature } from '../types';
import { FlowStudioFetchHttpService } from './http-service';
import { FlowStudioFetchRssService } from './rss-service';

/** The `http-rss` feature: the network services behind the HTTP and RSS blocks. */
export const httpRssFeature: FlowFeature = {
    id: 'http-rss',
    messages: {
        en: {
            title: 'HTTP and RSS connectors',
            secretMissing: 'The secret "{name}" is not in the Flow vault. Save it with: flow secrets set {name}',
            notAFeed: 'The address {url} is not an RSS or Atom feed, and no feed was found on it.',
            feedFailed: 'The feed {url} answered with status {status}.'
        },
        'pt-BR': {
            title: 'Conectores HTTP e RSS',
            secretMissing: 'O segredo "{name}" não está no cofre do Flow. Salve-o com: flow secrets set {name}',
            notAFeed: 'O endereço {url} não é um feed RSS ou Atom, e nenhum feed foi encontrado nele.',
            feedFailed: 'O feed {url} respondeu com o status {status}.'
        }
    },
    services: ctx => ({
        http: new FlowStudioFetchHttpService({ workspaceRoot: ctx.workspaceRoot, secrets: ctx.secrets }),
        rss: new FlowStudioFetchRssService()
    })
};

export { FlowStudioFetchHttpService, extractCss, extractJsonPath, fetchWithRetries, isRetryableStatus, pageText } from './http-service';
export { FlowStudioFetchRssService, discoverFeeds, parseFeed } from './rss-service';
