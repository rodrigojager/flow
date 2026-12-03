import { registerMessages, t } from '@cybervinci/flow-shared';
import { FlowStandaloneProviderService } from './standalone-provider';
import type { FlowFeature, FlowFeatureContext, FlowFeatureSecrets } from './features/types';

/** Vault namespace of generic secrets: same master key as providers, separate file. */
const SECRETS_NAMESPACE = 'secrets';
const SECRET_NAME = /^[A-Za-z0-9._-]{1,128}$/;
const SECRET_VALUE_MAX_LENGTH = 64 * 1024;

registerMessages('secrets', {
    en: {
        invalidName: 'Invalid secret name "{name}". Use letters, digits, ".", "_" or "-" (up to 128).',
        emptyValue: 'The secret value is empty.',
        tooLong: 'The secret value exceeds the allowed size.',
        saved: 'Secret {name} saved in the Flow vault.',
        deleted: 'Secret {name} deleted.',
        notFound: 'Secret {name} does not exist.',
        none: 'No secrets stored.',
        envMissing: 'The environment variable {name} is empty.',
        usage: 'Usage: flow secrets set <name> [--value-env <variable>] | flow secrets list [--json] | flow secrets delete <name>. The value of set is read from standard input.',
        unknownAction: 'Unknown secrets action: {action}.',
        bodyValue: 'The body must contain "value" as a non-empty string.'
    },
    'pt-BR': {
        invalidName: 'Nome de segredo inválido "{name}". Use letras, dígitos, ".", "_" ou "-" (até 128).',
        emptyValue: 'O valor do segredo está vazio.',
        tooLong: 'O valor do segredo excede o tamanho permitido.',
        saved: 'Segredo {name} salvo no cofre do Flow.',
        deleted: 'Segredo {name} apagado.',
        notFound: 'O segredo {name} não existe.',
        none: 'Nenhum segredo guardado.',
        envMissing: 'A variável de ambiente {name} está vazia.',
        usage: 'Uso: flow secrets set <nome> [--value-env <variável>] | flow secrets list [--json] | flow secrets delete <nome>. O valor de set é lido da entrada padrão.',
        unknownAction: 'Ação de secrets desconhecida: {action}.',
        bodyValue: 'O body deve conter "value" como texto não vazio.'
    }
});

function vault(): FlowStandaloneProviderService {
    return new FlowStandaloneProviderService();
}

function assertSecretName(name: string): void {
    if (!SECRET_NAME.test(name)) throw new Error(t('secrets.invalidName', { name }));
}

function assertSecretValue(value: string): void {
    if (!value.length) throw new Error(t('secrets.emptyValue'));
    if (value.length > SECRET_VALUE_MAX_LENGTH) throw new Error(t('secrets.tooLong'));
}

export async function getSecret(name: string): Promise<string | undefined> {
    assertSecretName(name);
    return vault().readVaultEntry(SECRETS_NAMESPACE, name);
}

export async function setSecret(name: string, value: string): Promise<void> {
    assertSecretName(name);
    assertSecretValue(value);
    await vault().writeVaultEntry(SECRETS_NAMESPACE, name, value);
}

/** Resolves false when the secret did not exist. */
export async function deleteSecret(name: string): Promise<boolean> {
    assertSecretName(name);
    const service = vault();
    const existed = (await service.listVaultEntries(SECRETS_NAMESPACE)).includes(name);
    if (existed) await service.writeVaultEntry(SECRETS_NAMESPACE, name, undefined);
    return existed;
}

/** Names only; values never leave the vault through this function. */
export async function listSecretNames(): Promise<string[]> {
    return vault().listVaultEntries(SECRETS_NAMESPACE);
}

export const vaultSecrets: FlowFeatureSecrets = { get: getSecret, set: setSecret };

const readStandardInput = async (): Promise<string> => {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
};


const runSecretsCommand = async (remaining: string[], ctx: FlowFeatureContext): Promise<void> => {
    const action = remaining[0]?.toLowerCase() || 'list';
    if (action === 'set') {
        const name = remaining[1];
        if (!name) throw new Error(t('secrets.usage'));
        const variable = ctx.options['value-env'];
        const value = variable ? process.env[variable] : await readStandardInput();
        if (variable && !value) throw new Error(t('secrets.envMissing', { name: variable }));
        await setSecret(name, value || '');
        process.stdout.write(`${t('secrets.saved', { name })}\n`);
        return;
    }
    if (action === 'delete') {
        const name = remaining[1];
        if (!name) throw new Error(t('secrets.usage'));
        const existed = await deleteSecret(name);
        process.stdout.write(`${t(existed ? 'secrets.deleted' : 'secrets.notFound', { name })}\n`);
        return;
    }
    if (action !== 'list') throw new Error(`${t('secrets.unknownAction', { action })} ${t('secrets.usage')}`);
    const names = await listSecretNames();
    if (ctx.options.json) {
        process.stdout.write(`${JSON.stringify({ secrets: names.map(name => ({ name, present: true })) }, null, 2)}\n`);
        return;
    }
    process.stdout.write(names.length ? `${names.join('\n')}\n` : `${t('secrets.none')}\n`);
};

/** Secrets are part of the host, not one of the ten plan features: `flow secrets` and `/api/secrets`. */
export const secretsFeature: FlowFeature = {
    id: 'secrets',
    commands: { secrets: runSecretsCommand },
    routes: [
        async ({ method, pathname, parsed, sendJson }) => {
            if (method !== 'GET' || pathname !== '/api/secrets') return false;
            const stored = await listSecretNames();
            const asked = (parsed.searchParams.get('names') || '').split(',').map(item => item.trim()).filter(Boolean);
            const names = asked.length ? asked : stored;
            sendJson(200, { ok: true, secrets: names.map(name => ({ name, present: stored.includes(name) })) });
            return true;
        },
        async ({ method, pathname, sendJson, body }) => {
            const match = pathname.match(/^\/api\/secrets\/([^/]+)$/);
            if (!match || (method !== 'POST' && method !== 'DELETE')) return false;
            const name = decodeURIComponent(match[1]);
            if (!SECRET_NAME.test(name)) {
                sendJson(400, { ok: false, error: t('secrets.invalidName', { name }) });
                return true;
            }
            if (method === 'DELETE') {
                const existed = await deleteSecret(name);
                sendJson(existed ? 200 : 404, { ok: existed, name, present: false });
                return true;
            }
            const payload = await body();
            if (typeof payload?.value !== 'string' || !payload.value.length) {
                sendJson(400, { ok: false, error: t('secrets.bodyValue') });
                return true;
            }
            await setSecret(name, payload.value);
            sendJson(200, { ok: true, name, present: true });
            return true;
        }
    ]
};
