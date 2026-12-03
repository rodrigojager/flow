'use strict';

const net = require('node:net');

/**
 * Fake SMTP server on `node:net` (SMTP is not HTTP). It speaks plain ESMTP without STARTTLS, accepts AUTH PLAIN
 * and AUTH LOGIN with any credentials, and records every delivered message in `messages` as
 * `{ from, to, user, data }` (`data` is the raw RFC 5322 message). Passwords are not recorded.
 */
async function startFakeSmtp() {
    const messages = [];
    const server = net.createServer(socket => {
        socket.setEncoding('utf8');
        let buffer = '';
        let mode = 'command';
        let current = { from: '', to: [], user: undefined, data: '' };
        let user;
        const send = line => socket.write(`${line}\r\n`);
        send('220 fake.smtp.test ESMTP');
        const command = line => {
            const upper = line.toUpperCase();
            if (mode === 'auth-login-user') { user = Buffer.from(line, 'base64').toString('utf8'); mode = 'auth-login-pass'; return send('334 UGFzc3dvcmQ6'); }
            if (mode === 'auth-login-pass') { mode = 'command'; return send('235 2.7.0 Authentication successful'); }
            if (upper.startsWith('EHLO')) return socket.write('250-fake.smtp.test\r\n250-AUTH PLAIN LOGIN\r\n250-8BITMIME\r\n250 SMTPUTF8\r\n');
            if (upper.startsWith('HELO')) return send('250 fake.smtp.test');
            if (upper.startsWith('AUTH PLAIN')) {
                const encoded = line.split(' ')[2];
                user = encoded ? Buffer.from(encoded, 'base64').toString('utf8').split('\u0000')[1] : undefined;
                return send('235 2.7.0 Authentication successful');
            }
            if (upper.startsWith('AUTH LOGIN')) { mode = 'auth-login-user'; return send('334 VXNlcm5hbWU6'); }
            if (upper.startsWith('MAIL FROM:')) { current = { from: /<([^>]*)>/.exec(line)?.[1] || '', to: [], user, data: '' }; return send('250 OK'); }
            if (upper.startsWith('RCPT TO:')) { current.to.push(/<([^>]*)>/.exec(line)?.[1] || ''); return send('250 OK'); }
            if (upper === 'DATA') { mode = 'data'; return send('354 End data with <CR><LF>.<CR><LF>'); }
            if (upper === 'RSET') { current = { from: '', to: [], user, data: '' }; return send('250 OK'); }
            if (upper === 'NOOP') return send('250 OK');
            if (upper === 'QUIT') { send('221 Bye'); return socket.end(); }
            return send('502 Command not implemented');
        };
        socket.on('data', chunk => {
            buffer += chunk;
            for (;;) {
                if (mode === 'data') {
                    const end = buffer.indexOf('\r\n.\r\n');
                    if (end < 0) return;
                    current.data = buffer.slice(0, end).replace(/^\.\./gm, '.');
                    buffer = buffer.slice(end + 5);
                    messages.push(current);
                    mode = 'command';
                    send('250 OK queued');
                    continue;
                }
                const newline = buffer.indexOf('\r\n');
                if (newline < 0) return;
                const line = buffer.slice(0, newline);
                buffer = buffer.slice(newline + 2);
                command(line);
            }
        });
        socket.on('error', () => undefined);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
        messages,
        host: '127.0.0.1',
        port: server.address().port,
        async close() { await new Promise(resolve => server.close(resolve)); }
    };
}

module.exports = { startFakeSmtp };
