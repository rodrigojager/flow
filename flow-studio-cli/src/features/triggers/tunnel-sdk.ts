import type * as NgrokSdk from '@ngrok/ngrok';

/** The module of the SDK: `@ngrok/ngrok`, or the one `FLOW_TEST_NGROK_SDK` names when `FLOW_TEST_HOOKS=1`. */
function sdkModuleName(): string {
    const fake = process.env.FLOW_TEST_HOOKS === '1' ? process.env.FLOW_TEST_NGROK_SDK : undefined;
    return fake || '@ngrok/ngrok';
}

/** The ngrok SDK, loaded when a tunnel first opens, so that starting the CLI or the daemon does not load it. */
function ngrokSdk(): Pick<typeof NgrokSdk, 'forward'> {
    return require(sdkModuleName()) as Pick<typeof NgrokSdk, 'forward'>;
}

/** Whether the SDK (an optional dependency) is installed; resolving it does not load it. */
export function ngrokSdkInstalled(): boolean {
    try {
        require.resolve(sdkModuleName());
        return true;
    } catch {
        return false;
    }
}

/** Opens a tunnel to `127.0.0.1:<port>` through the SDK, with the token the caller read from the vault. */
export async function startNgrokSdk(port: number, authtoken: string): Promise<{ url: string; close(): Promise<void> }> {
    const listener = await ngrokSdk().forward({ addr: `127.0.0.1:${port}`, authtoken });
    const url = listener.url();
    if (!url) {
        await listener.close();
        throw new Error('the tunnel opened without a public address');
    }
    return { url, close: () => listener.close() };
}
