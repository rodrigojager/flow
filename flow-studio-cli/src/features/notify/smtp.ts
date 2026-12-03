import path from 'node:path';
import type * as Nodemailer from 'nodemailer';
import type { FlowSmtpSettings } from './settings';

export interface FlowEmailMessage {
    to: string[];
    subject: string;
    text: string;
    /** File paths sent as attachments. */
    attachments: string[];
}

export interface FlowEmailSender {
    send(message: FlowEmailMessage): Promise<{ messageId: string }>;
}

/** SMTP sender on nodemailer; `password` is resolved from the vault by the caller and never stored. */
export function createSmtpSender(settings: FlowSmtpSettings, password?: string): FlowEmailSender {
    // nodemailer is loaded when a sender is created, so that starting the CLI does not load it.
    const nodemailer = require('nodemailer') as typeof Nodemailer;
    const transport = nodemailer.createTransport({
        host: settings.host,
        port: settings.port,
        secure: settings.secure,
        ...(settings.user ? { auth: { user: settings.user, pass: password || '' } } : {}),
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 30_000
    });
    return {
        async send(message) {
            try {
                const info = await transport.sendMail({
                    from: settings.from,
                    to: message.to.join(', '),
                    subject: message.subject,
                    text: message.text,
                    attachments: message.attachments.map(file => ({ filename: path.basename(file), path: file }))
                });
                return { messageId: String(info.messageId || '') };
            } finally {
                transport.close();
            }
        }
    };
}
