import { api } from '../../app/session';
import type { PackInfo, PackResult, SelfTestReport } from './model';

/** Routes of the `pack` feature of the CLI (`flow-studio-cli/src/features/pack/`). */
export const packApi = {
    /** Gradients, shapes and icon sizes of `flow pack`. */
    info: () => api().request<PackInfo & { ok: boolean }>('GET', '/api/pack'),
    /** `flow pack` with the wizard's options; `dryRun` answers the report, files, sanitized icon and command only. */
    pack: (body: Record<string, unknown>) => api().request<PackResult>('POST', '/api/pack', { body }),
    /** Opens the produced app's folder in the Explorer of the computer running `flow serve`. */
    reveal: (file: string) => api().request<{ ok: boolean; folder: string; opened: boolean }>('POST', '/api/pack/reveal', { body: { file } }),
    /** Runs the produced app's own `--self-test`. */
    selfTest: (file: string) => api().request<{ ok: boolean; report: SelfTestReport }>('POST', '/api/pack/self-test', { body: { file } })
};
