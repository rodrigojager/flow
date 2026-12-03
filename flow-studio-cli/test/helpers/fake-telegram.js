'use strict';

const http = require('node:http');

/** Fields of a multipart/form-data body: plain fields as text, file parts as `{ filename, size }`. */
function parseMultipart(body, contentType) {
    const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
    if (!boundary) return {};
    const fields = {};
    const files = {};
    for (const part of body.toString('latin1').split(`--${boundary[1] || boundary[2]}`)) {
        const headerEnd = part.indexOf('\r\n\r\n');
        if (headerEnd < 0) continue;
        const headers = part.slice(0, headerEnd);
        const name = /name="([^"]+)"/i.exec(headers)?.[1];
        if (!name) continue;
        const value = part.slice(headerEnd + 4).replace(/\r\n$/, '');
        const quoted = /filename=(?:"([^"]*)"|([^;\r\n]+))/i.exec(headers);
        const filename = quoted ? (quoted[1] ?? quoted[2]).trim() : undefined;
        if (filename !== undefined) files[name] = { filename, size: Buffer.byteLength(value, 'latin1') };
        else fields[name] = Buffer.from(value, 'latin1').toString('utf8');
    }
    return { ...fields, __files: files };
}

/** JSON-encoded fields (reply_markup) arrive as text in multipart bodies. */
function decodeFields(params) {
    for (const key of ['reply_markup', 'chat_id', 'message_id']) {
        if (typeof params[key] === 'string') {
            try { params[key] = JSON.parse(params[key]); } catch { /* keep the text */ }
        }
    }
    return params;
}

/**
 * Fake Telegram Bot API on `node:http`, for grammY with `client.apiRoot`. It implements getMe, deleteWebhook,
 * getUpdates (long polling: it holds the request until an update arrives or `timeout` expires), sendMessage,
 * sendPhoto, sendDocument, answerCallbackQuery and editMessageReplyMarkup, and records every call in `calls`
 * as `{ method, params }` (file parts in `params.__files`). `pushUpdate(update)` queues an update.
 * `maxConcurrentPolls` is the largest number of `getUpdates` requests held at once.
 */
async function startFakeTelegram({ token }) {
    const state = { calls: [], updates: [], nextUpdateId: 1, nextMessageId: 1, waiters: [], activePolls: 0, maxConcurrentPolls: 0 };
    const reply = (res, result, ok = true) => {
        res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
        res.end(JSON.stringify(ok ? { ok, result } : { ok, error_code: 401, description: 'Unauthorized' }));
    };
    const sentMessage = (params, extra) => ({
        message_id: state.nextMessageId++, date: Math.floor(Date.now() / 1000),
        chat: { id: Number(params.chat_id) || params.chat_id, type: 'private' }, ...extra,
        ...(params.reply_markup ? { reply_markup: params.reply_markup } : {})
    });
    const server = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        const match = /^\/bot([^/]+)\/(\w+)/.exec(req.url || '');
        if (!match || match[1] !== token) return reply(res, null, false);
        const method = match[2];
        const contentType = req.headers['content-type'] || '';
        let params = {};
        if (contentType.startsWith('multipart/form-data')) params = parseMultipart(body, contentType);
        else if (body.length) params = JSON.parse(body.toString('utf8'));
        decodeFields(params);
        if (method !== 'getUpdates') state.calls.push({ method, params });
        switch (method) {
            case 'getMe': return reply(res, { id: 42, is_bot: true, first_name: 'Flow', username: 'flow_test_bot' });
            case 'deleteWebhook': return reply(res, true);
            case 'getUpdates': {
                state.activePolls++;
                state.maxConcurrentPolls = Math.max(state.maxConcurrentPolls, state.activePolls);
                res.once('close', () => { state.activePolls--; });
                const offset = params.offset || 0;
                const deadline = Date.now() + (params.timeout || 0) * 1000;
                state.updates = state.updates.filter(update => update.update_id >= offset);
                while (!state.updates.length && Date.now() < deadline && !res.destroyed) {
                    await new Promise(resolve => { state.waiters.push(resolve); setTimeout(resolve, Math.max(0, deadline - Date.now())); });
                }
                return reply(res, state.updates.slice(0, params.limit || 100));
            }
            case 'sendMessage': return reply(res, sentMessage(params, { text: params.text }));
            case 'sendPhoto': return reply(res, sentMessage(params, { photo: [{ file_id: `photo-${state.nextMessageId}`, file_unique_id: 'p', width: 1, height: 1 }], ...(params.caption ? { caption: params.caption } : {}) }));
            case 'sendDocument': return reply(res, sentMessage(params, { document: { file_id: `doc-${state.nextMessageId}`, file_unique_id: 'd' }, ...(params.caption ? { caption: params.caption } : {}) }));
            case 'answerCallbackQuery': return reply(res, true);
            case 'editMessageReplyMarkup': return reply(res, sentMessage(params, { text: '' }));
            default: return reply(res, true);
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
        state,
        apiRoot: `http://127.0.0.1:${server.address().port}`,
        calls: method => state.calls.filter(call => call.method === method),
        /** The largest number of `getUpdates` requests held at once. */
        get maxConcurrentPolls() { return state.maxConcurrentPolls; },
        pushUpdate(update) {
            state.updates.push({ update_id: state.nextUpdateId++, ...update });
            for (const wake of state.waiters.splice(0)) wake();
        },
        async close() {
            for (const wake of state.waiters.splice(0)) wake();
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
        }
    };
}

module.exports = { startFakeTelegram };
