import { registerMessages, type FlowMessageBundles } from 'flow-studio-shared';

/** HTTP server error responses and server console lines (namespace `server`). */
export const SERVER_MESSAGES: FlowMessageBundles = {
    en: {
        listening: 'Flow Studio server at {url}',
        workspace: 'Workspace: {path}',
        assetsNotFound: 'Flow Studio assets not found: {paths}',
        originNotAllowed: 'Origin not allowed.',
        invalidToken: 'Session token missing or invalid.',
        providerModelNotFound: 'Provider or model not found in the catalog.',
        graphRequired: 'body must contain graph.',
        graphFileExists: 'A file already exists at {path}; a new flow is never saved over it.',
        instructionRequired: 'instruction is required.',
        authorUnavailable: 'No author available. Install the Codex/OpenCode CLI or configure a command in the profile.',
        compareRequired: 'left and right are required.',
        routeNotFound: 'Route not found: {path}',
        bodyTooLarge: 'Body exceeds {bytes} bytes.',
        memoryApprovalInvalid: 'memoryApprovals[{index}] must contain id, revision, scope, graphId, nodeId and a SHA-256 candidateDigest.',
        digestRequestInvalid: 'Invalid candidate/scope for computing the memory digest.',
        'gate.notObject': 'gate must be a human decision object.',
        'gate.fieldNotAllowed': 'Field gate.{field} is not allowed in a human resume.',
        'gate.decisionId': 'gate.decisionId must identify a decision declared by the flow.',
        'gate.action': 'gate.action must be continue, wait or fail.',
        'gate.toNodeId': 'gate.toNodeId must be a non-empty string.',
        'gate.message': 'gate.message must be a string of up to 10000 characters.',
        'gate.evidence': 'gate.evidence must contain at most 32 valid artifacts.'
    },
    'pt-BR': {
        listening: 'Flow Studio server em {url}',
        workspace: 'Workspace: {path}',
        assetsNotFound: 'Assets do Flow Studio não encontrados: {paths}',
        originNotAllowed: 'Origin não permitida.',
        invalidToken: 'Token de sessão ausente ou inválido.',
        providerModelNotFound: 'Provider ou modelo não encontrado no catálogo.',
        graphRequired: 'body deve conter graph.',
        graphFileExists: 'Já existe um arquivo em {path}; um fluxo novo nunca é salvo por cima dele.',
        instructionRequired: 'instruction é obrigatória.',
        authorUnavailable: 'Nenhum autor disponível. Instale Codex/OpenCode CLI ou configure um comando no perfil.',
        compareRequired: 'left e right são obrigatórios.',
        routeNotFound: 'Rota não encontrada: {path}',
        bodyTooLarge: 'Body excede {bytes} bytes.',
        memoryApprovalInvalid: 'memoryApprovals[{index}] deve conter id, revision, scope, graphId, nodeId e candidateDigest SHA-256.',
        digestRequestInvalid: 'candidate/scope inválidos para cálculo do digest de memória.',
        'gate.notObject': 'gate deve ser um objeto de decisão humana.',
        'gate.fieldNotAllowed': 'Campo gate.{field} não é permitido em uma retomada humana.',
        'gate.decisionId': 'gate.decisionId deve identificar uma decisão declarada pelo fluxo.',
        'gate.action': 'gate.action deve ser continue, wait ou fail.',
        'gate.toNodeId': 'gate.toNodeId deve ser uma string não vazia.',
        'gate.message': 'gate.message deve ser uma string de até 10000 caracteres.',
        'gate.evidence': 'gate.evidence deve conter no máximo 32 artefatos válidos.'
    }
};

registerMessages('server', SERVER_MESSAGES);
