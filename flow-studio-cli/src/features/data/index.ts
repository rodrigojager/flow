import type { FlowFeature } from '../types';
import { dataStorePath, FlowStudioSqliteDataService } from './data-service';

/** One open service per database file, shared by every run of the process. */
const services = new Map<string, FlowStudioSqliteDataService>();

export function workspaceDataService(workspaceRoot: string): FlowStudioSqliteDataService {
    const file = dataStorePath(workspaceRoot);
    let service = services.get(file);
    if (!service) {
        service = new FlowStudioSqliteDataService(file);
        services.set(file, service);
    }
    return service;
}

/** Closes every open workspace database (tests and shutdown). */
export function closeDataServices(): void {
    for (const service of services.values()) service.close();
    services.clear();
}

/** The `data` feature: the workspace data store behind the Data block and block cursors. */
export const dataFeature: FlowFeature = {
    id: 'data',
    messages: {
        en: {
            title: 'Workspace data store',
            collectionInvalid: 'Invalid collection name "{collection}": use up to 64 lowercase letters, digits, "-" or "_".',
            itemKeyMissing: 'An item has no value at its key "{key}".'
        },
        'pt-BR': {
            title: 'Armazenamento de dados do workspace',
            collectionInvalid: 'Nome de coleção inválido "{collection}": use até 64 letras minúsculas, dígitos, "-" ou "_".',
            itemKeyMissing: 'Um item não tem valor na sua chave "{key}".'
        }
    },
    services: ctx => ({ data: workspaceDataService(ctx.workspaceRoot) })
};

export { dataStorePath, FlowStudioSqliteDataService } from './data-service';
