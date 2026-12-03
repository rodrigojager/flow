'use strict';

const http = require('node:http');

/** One RSS 2.0 item. */
function rssItem(item) {
    return `<item><title>${item.title}</title><link>${item.link}</link><pubDate>${new Date(item.published).toUTCString()}</pubDate><description><![CDATA[<p>${item.summary}</p>]]></description><author>${item.author || 'desk@example.test'}</author></item>`;
}

/** One Atom entry. */
function atomEntry(item) {
    return `<entry><title type="text">${item.title}</title><link rel="alternate" href="${item.link}"/><id>${item.link}</id><published>${item.published}</published><updated>${item.published}</updated><summary>${item.summary}</summary><author><name>${item.author || 'Atom Desk'}</name></author></entry>`;
}

function rssDocument(items) {
    return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Alpha</title><link>http://alpha.test/</link><description>Alpha news</description>${items.map(rssItem).join('')}</channel></rss>`;
}

function atomDocument(items) {
    return `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Beta</title><id>urn:beta</id><updated>2026-01-01T00:00:00Z</updated>${items.map(atomEntry).join('')}</feed>`;
}

/**
 * Fake web on `node:http` for the HTTP and RSS blocks. Every request is recorded in `requests`
 * (method, path, headers, body). Routes:
 * - `/api/echo` (any method): answers JSON with the method, query, x-trace header and body it received;
 * - `/api/items`: JSON `{ items: [...] }`;
 * - `/api/flaky`: 503 while `failuresLeft` > 0, then JSON `{ ok: true }`;
 * - `/api/large`: a JSON body of `largeBytes` bytes;
 * - `/page`: an HTML page with a list of links;
 * - `/feeds/alpha.xml` (RSS 2.0), `/feeds/beta.xml` (Atom), `/feeds/gamma.xml` (RSS 2.0): items from `feeds`;
 * - `/site`: an HTML page announcing `/feeds/gamma.xml` with `<link rel="alternate">`.
 */
async function startFakeWeb() {
    const state = {
        requests: [],
        failuresLeft: 0,
        largeBytes: 64 * 1024,
        feeds: { alpha: [], beta: [], gamma: [] }
    };
    const server = http.createServer((request, response) => {
        const chunks = [];
        request.on('data', chunk => chunks.push(chunk));
        request.on('end', () => {
            const url = new URL(request.url, 'http://fake.test');
            const body = Buffer.concat(chunks).toString('utf-8');
            state.requests.push({ method: request.method, path: url.pathname, query: url.search, headers: request.headers, body });
            const send = (status, type, payload) => {
                response.writeHead(status, { 'content-type': type });
                response.end(payload);
            };
            switch (url.pathname) {
                case '/api/echo':
                    return send(200, 'application/json', JSON.stringify({ method: request.method, query: url.search, traced: request.headers['x-trace'], body }));
                case '/api/items':
                    return send(200, 'application/json', JSON.stringify({ items: [{ id: 1, title: 'First', tags: ['a'] }, { id: 2, title: 'Second', tags: ['b'] }] }));
                case '/api/flaky':
                    if (state.failuresLeft > 0) {
                        state.failuresLeft -= 1;
                        return send(503, 'text/plain', 'try again');
                    }
                    return send(200, 'application/json', JSON.stringify({ ok: true }));
                case '/api/missing':
                    return send(404, 'text/plain', 'not here');
                case '/api/large':
                    return send(200, 'application/json', JSON.stringify({ blob: 'x'.repeat(state.largeBytes) }));
                case '/page':
                    return send(200, 'text/html; charset=utf-8', '<html><head><title>Page</title><style>.x{}</style></head><body><h1>Headlines</h1><ul><li class="story"><a href="/one">Story one</a></li><li class="story"><a href="/two">Story two</a></li></ul><script>var hidden = 1;</script></body></html>');
                case '/feeds/alpha.xml':
                    return send(200, 'application/rss+xml', rssDocument(state.feeds.alpha));
                case '/feeds/beta.xml':
                    return send(200, 'application/atom+xml', atomDocument(state.feeds.beta));
                case '/feeds/gamma.xml':
                    return send(200, 'application/rss+xml', rssDocument(state.feeds.gamma));
                case '/site':
                    return send(200, 'text/html', '<html><head><title>Gamma</title><link rel="alternate" type="application/rss+xml" title="Gamma" href="/feeds/gamma.xml"></head><body>Gamma site</body></html>');
                default:
                    return send(404, 'text/plain', 'not found');
            }
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    return Object.assign(state, {
        base: `http://127.0.0.1:${port}`,
        host: `127.0.0.1:${port}`,
        close: () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()); })
    });
}

module.exports = { startFakeWeb };
