import { FLOW_GRAPH_FORMAT } from './formats';
import Ajv2020 from 'ajv/dist/2020';
import type {
    FlowStudioAuthorAdapter,
    FlowStudioAuthorRequest,
    FlowStudioAuthorResult,
    FlowStudioGraph,
    FlowStudioNodeType
} from './types';
import { validateFlowStudioGraph } from './engine';
import { BLOCK_HANDLERS, FLOW_STUDIO_NODE_TYPES } from './blocks/index';
import { applyGraphRules, FLOW_STUDIO_RULE_SET_SCHEMA } from './rules';
import { FLOW_STUDIO_TRIGGER_SCHEMA } from './triggers';
import { isRecord } from './guards';
import { entryFields, entrySchema, FLOW_STUDIO_INPUT_CONFIG_SCHEMA } from './input-schema';
import { locale, registerMessages, t } from './i18n';
import './messages/engine';
import type { FlowStudioNode, FlowStudioRuleSet, FlowStudioTrigger } from './types';

function msg(key: string, params?: Record<string, string>): string {
    return t(`engine.${key}`, params);
}

registerMessages('authoring', {
    en: {
        'type.input': 'receives what you give when the run starts',
        'type.context': 'gathers context from memory, state and files',
        'type.agent': 'an AI agent works on the task',
        'type.playbook': 'runs a reusable playbook',
        'type.action': 'uses tools',
        'type.command': 'runs the program "{command}" on this computer',
        'type.memory_write': 'saves approved memories',
        'type.router': 'chooses the next step',
        'type.routerRules': 'goes one way when {rules}, the other way otherwise',
        'type.fork': 'starts branches that run at the same time',
        'type.dynamic_parallel': 'repeats a step for each item of a list, several at a time',
        'type.tournament': 'compares alternatives and keeps the best',
        'type.join': 'waits for the branches and joins their results',
        'type.gate': 'waits for an approval or a check',
        'type.wait': 'waits for a time or an event',
        'type.subgraph': 'runs another flow',
        'type.loop': 'repeats steps up to a limit',
        'type.transform': 'reshapes the data',
        'type.report': 'writes a report',
        'type.end': 'the flow ends',
        'type.http': 'calls the site {host}',
        'type.rss': 'reads {count} news feeds',
        'type.store': 'uses the data collection "{collection}" ({operation})',
        'type.chart': 'draws a {kind} chart',
        'type.notify': 'sends a notification ({channels})',
        'type.dialog': 'asks you "{title}" (choices: {actions})',
        'type.mcp': 'calls the tool "{tool}" of the connector "{server}"',
        'type.other': 'a "{type}" step',
        'rule.exists': '{path} has a value',
        'rule.notExists': '{path} is empty',
        'rule.eq': '{path} is {value}',
        'rule.ne': '{path} is not {value}',
        'rule.gt': '{path} is greater than {value}',
        'rule.gte': '{path} is at least {value}',
        'rule.lt': '{path} is less than {value}',
        'rule.lte': '{path} is at most {value}',
        'rule.contains': '{path} contains {value}',
        'rule.lengthGt': '{path} has more than {value} items',
        'rule.lengthEq': '{path} has exactly {value} items',
        'rule.matches': '{path} matches the pattern {value}',
        'rule.and': 'and',
        'rule.or': 'or',
        'outline.triggerEvery': 'It runs by itself every {every}{window} ({tz} time).',
        'outline.triggerCron': 'It runs by itself on the schedule "{cron}"{window} ({tz} time).',
        'outline.window': ', between {from} and {to}',
        'outline.triggerWebhook': 'It runs when a web address receives a call (webhook "{id}").',
        'outline.triggerFolder': 'It runs for each new file in the folder {path}.',
        'outline.triggerRun': 'It runs when the flow "{graph}" ends.',
        'outline.triggerEmail': 'It runs for each new e-mail in {mailbox} of {user}.',
        'outline.triggerGit': 'It runs for each new commit on the branch {branch} of {repository}.',
        'outline.triggerLogon': 'It runs when you sign in to the computer.',
        'outline.triggerTelegram': 'It runs when you send /run {command} in Telegram.',
        'outline.triggerOff': 'It has triggers that are turned off.',
        'outline.manual': 'It runs when you start it.',
        'outline.inputNone': 'It needs nothing to start.',
        'outline.input': 'It asks for: {fields}.',
        'outline.steps': 'Steps:',
        'outline.step': '{index}. {label}: {what}.',
        'outline.network': 'It may reach these sites: {hosts}.',
        'outline.waits': 'It stops to ask you at: {labels}.',
        'simulated.summary': 'Simulated draft with the blocks {blocks}, built without an AI model.',
        'simulated.assumption': 'Simulated authoring: the block settings are the documented examples; review them before running.',
        'simulated.name': 'Simulated draft',
        'simulated.start': 'Start',
        'simulated.end': 'Done',
        'blockName.http': 'HTTP request',
        'blockName.rss': 'Read feeds',
        'blockName.store': 'Data',
        'blockName.chart': 'Chart',
        'blockName.notify': 'Notify',
        'blockName.dialog': 'Dialog',
        'blockName.mcp': 'MCP tool'
    },
    'pt-BR': {
        'type.input': 'recebe o que você informa ao iniciar a execução',
        'type.context': 'reúne contexto da memória, do estado e de arquivos',
        'type.agent': 'um agente de IA trabalha na tarefa',
        'type.playbook': 'executa um playbook reutilizável',
        'type.action': 'usa ferramentas',
        'type.command': 'executa o programa "{command}" neste computador',
        'type.memory_write': 'grava memórias aprovadas',
        'type.router': 'escolhe o próximo passo',
        'type.routerRules': 'segue por um caminho quando {rules} e pelo outro caso contrário',
        'type.fork': 'inicia ramos que rodam ao mesmo tempo',
        'type.dynamic_parallel': 'repete um passo para cada item de uma lista, vários de cada vez',
        'type.tournament': 'compara alternativas e fica com a melhor',
        'type.join': 'espera os ramos e junta os resultados',
        'type.gate': 'espera uma aprovação ou uma verificação',
        'type.wait': 'espera um horário ou um evento',
        'type.subgraph': 'executa outro fluxo',
        'type.loop': 'repete passos até um limite',
        'type.transform': 'reorganiza os dados',
        'type.report': 'escreve um relatório',
        'type.end': 'o fluxo termina',
        'type.http': 'chama o site {host}',
        'type.rss': 'lê {count} feeds de notícias',
        'type.store': 'usa a coleção de dados "{collection}" ({operation})',
        'type.chart': 'desenha um gráfico do tipo {kind}',
        'type.notify': 'envia uma notificação ({channels})',
        'type.dialog': 'pergunta a você "{title}" (opções: {actions})',
        'type.mcp': 'chama a ferramenta "{tool}" do conector "{server}"',
        'type.other': 'um passo do tipo "{type}"',
        'rule.exists': '{path} tem um valor',
        'rule.notExists': '{path} está vazio',
        'rule.eq': '{path} é {value}',
        'rule.ne': '{path} não é {value}',
        'rule.gt': '{path} é maior que {value}',
        'rule.gte': '{path} é pelo menos {value}',
        'rule.lt': '{path} é menor que {value}',
        'rule.lte': '{path} é no máximo {value}',
        'rule.contains': '{path} contém {value}',
        'rule.lengthGt': '{path} tem mais de {value} itens',
        'rule.lengthEq': '{path} tem exatamente {value} itens',
        'rule.matches': '{path} segue o padrão {value}',
        'rule.and': 'e',
        'rule.or': 'ou',
        'outline.triggerEvery': 'Ele roda sozinho a cada {every}{window} (horário de {tz}).',
        'outline.triggerCron': 'Ele roda sozinho na agenda "{cron}"{window} (horário de {tz}).',
        'outline.window': ', entre {from} e {to}',
        'outline.triggerWebhook': 'Ele roda quando um endereço web recebe uma chamada (webhook "{id}").',
        'outline.triggerFolder': 'Ele roda para cada arquivo novo na pasta {path}.',
        'outline.triggerRun': 'Ele roda quando o fluxo "{graph}" termina.',
        'outline.triggerEmail': 'Ele roda para cada e-mail novo em {mailbox} de {user}.',
        'outline.triggerGit': 'Ele roda para cada commit novo no branch {branch} de {repository}.',
        'outline.triggerLogon': 'Ele roda quando você entra no computador.',
        'outline.triggerTelegram': 'Ele roda quando você envia /run {command} no Telegram.',
        'outline.triggerOff': 'Ele tem gatilhos que estão desligados.',
        'outline.manual': 'Ele roda quando você o inicia.',
        'outline.inputNone': 'Ele não precisa de nada para começar.',
        'outline.input': 'Ele pede: {fields}.',
        'outline.steps': 'Passos:',
        'outline.step': '{index}. {label}: {what}.',
        'outline.network': 'Ele pode acessar estes sites: {hosts}.',
        'outline.waits': 'Ele para e pergunta a você em: {labels}.',
        'simulated.summary': 'Rascunho simulado com os blocos {blocks}, montado sem modelo de IA.',
        'simulated.assumption': 'Autoria simulada: as configurações dos blocos são os exemplos documentados; revise-as antes de executar.',
        'simulated.name': 'Rascunho simulado',
        'simulated.start': 'Início',
        'simulated.end': 'Concluído',
        'blockName.http': 'Requisição HTTP',
        'blockName.rss': 'Ler feeds',
        'blockName.store': 'Dados',
        'blockName.chart': 'Gráfico',
        'blockName.notify': 'Notificar',
        'blockName.dialog': 'Diálogo',
        'blockName.mcp': 'Ferramenta MCP'
    }
});

const AUTHOR_NODE_TYPES: FlowStudioNodeType[] = [...FLOW_STUDIO_NODE_TYPES];
const BLOCK_CONFIG_PROPERTIES: Record<string, unknown> = Object.fromEntries(BLOCK_HANDLERS.map(handler => [handler.configKey, handler.configSchema]));

export const FLOW_STUDIO_GRAPH_SCHEMA: Record<string, unknown> = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://flow.local/schemas/flow.json',
    title: 'Flow GraphSpec',
    type: 'object',
    additionalProperties: false,
    required: ['format', 'id', 'name', 'start', 'nodes', 'edges'],
    properties: {
        format: { const: FLOW_GRAPH_FORMAT },
        id: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        description: { type: 'string' },
        start: { type: 'string', minLength: 1 },
        tags: { type: 'array', items: { type: 'string' }, uniqueItems: true },
        metadata: { type: 'object' },
        budget: { $ref: '#/$defs/budget' },
        permissions: { $ref: '#/$defs/permissions' },
        state: {
            type: 'object',
            additionalProperties: false,
            properties: {
                strictWrites: { type: 'boolean' },
                initial: { type: 'object' },
                namespaces: {
                    type: 'object',
                    additionalProperties: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            description: { type: 'string' },
                            schema: { type: 'object' },
                            initial: { type: 'object' },
                            reducer: { $ref: '#/$defs/reducer' }
                        }
                    }
                }
            }
        },
        modelProfiles: { type: 'array', items: { $ref: '#/$defs/modelProfile' } },
        runners: { type: 'array', items: { $ref: '#/$defs/runner' } },
        subgraphs: { type: 'object', additionalProperties: { $ref: '#' } },
        triggers: { type: 'array', items: FLOW_STUDIO_TRIGGER_SCHEMA },
        onFailure: {
            type: 'object', additionalProperties: false,
            properties: {
                notify: { type: 'array', items: { enum: ['windows', 'telegram', 'email'] }, uniqueItems: true },
                email: { type: 'object', additionalProperties: false, required: ['to'], properties: { to: { type: 'array', items: { type: 'string', minLength: 1 } } } },
                startFlow: { type: 'string', minLength: 1 }
            }
        },
        nodes: { type: 'array', minItems: 1, items: { $ref: '#/$defs/node' } },
        edges: { type: 'array', items: { $ref: '#/$defs/edge' } }
    },
    $defs: {
        onError: {
            type: 'object', additionalProperties: false,
            properties: {
                retry: {
                    type: 'object', additionalProperties: false, required: ['times', 'delayMs'],
                    properties: { times: { type: 'integer', minimum: 0, maximum: 10 }, delayMs: { type: 'integer', minimum: 0 }, backoff: { enum: ['fixed', 'exponential'] } }
                },
                then: { enum: ['stop', 'continue', 'goto'] }, goto: { type: 'string', minLength: 1 }, output: { type: 'object' }
            }
        },
        budget: {
            type: 'object', additionalProperties: false,
            properties: {
                maxSteps: { type: 'integer', minimum: 1 }, maxDurationMs: { type: 'integer', minimum: 1 },
                maxCostUsd: { type: 'number', minimum: 0 }, maxInputTokens: { type: 'integer', minimum: 1 },
                maxOutputTokens: { type: 'integer', minimum: 1 }, maxParallelism: { type: 'integer', minimum: 1 },
                maxGeneratedScreens: { type: 'integer', minimum: 0, maximum: 50 }
            }
        },
        permissions: {
            type: 'object', additionalProperties: false,
            properties: {
                allow: { type: 'array', items: { type: 'string' } }, deny: { type: 'array', items: { type: 'string' } },
                requireApproval: { type: 'array', items: { type: 'string' } }, fileRoots: { type: 'array', items: { type: 'string' } },
                networkHosts: { type: 'array', items: { type: 'string' } }, commandPatterns: { type: 'array', items: { type: 'string' } }
            }
        },
        reducer: {
            type: 'object', additionalProperties: false, required: ['kind'],
            properties: { kind: { enum: ['replace', 'merge', 'append', 'sum', 'min', 'max', 'first', 'last', 'custom'] }, expression: { type: 'string' } }
        },
        runnerBinding: {
            type: 'object', additionalProperties: false, required: ['providerId'],
            properties: {
                runnerId: { type: 'string' }, providerId: { type: 'string' }, modelId: { type: 'string' }, profileId: { type: 'string' },
                reasoningEffort: { enum: ['none', 'low', 'medium', 'high', 'xhigh'] }, serviceTier: { enum: ['default', 'fast', 'flex'] },
                timeoutMs: { type: 'integer', minimum: 1 }, sessionId: { type: 'string' }, command: { type: 'string' },
                requiredCapabilities: { type: 'array', items: { type: 'string' } },
                fallbacks: { type: 'array', items: { $ref: '#/$defs/runnerBinding' } }
            }
        },
        modelProfile: {
            type: 'object', additionalProperties: false, required: ['id', 'name', 'providerId', 'modelId'],
            properties: {
                id: { type: 'string' }, name: { type: 'string' }, providerId: { type: 'string' }, modelId: { type: 'string' }, runnerId: { type: 'string' },
                description: { type: 'string' }, command: { type: 'string' }, contextWindow: { type: 'integer', minimum: 1 }, maxOutputTokens: { type: 'integer', minimum: 1 },
                costPerMTokPrompt: { type: 'number', minimum: 0 }, costPerMTokOutput: { type: 'number', minimum: 0 }, tags: { type: 'array', items: { type: 'string' } },
                capabilities: { type: 'array', items: { type: 'string' } }, reasonDefault: { enum: ['none', 'low', 'medium', 'high', 'xhigh'] }, serviceTierDefault: { enum: ['default', 'fast', 'flex'] }
            }
        },
        runner: {
            type: 'object', additionalProperties: false, required: ['id', 'name', 'kind', 'capabilities'],
            properties: {
                id: { type: 'string' }, name: { type: 'string' }, kind: { enum: ['flow', 'llm', 'codex', 'opencode', 'command', 'http', 'mcp', 'worker'] },
                providerId: { type: 'string' }, command: { type: 'string' }, endpoint: { type: 'string' }, capabilities: { type: 'array', items: { type: 'string' } },
                models: { type: 'array', items: { type: 'string' } }, metadata: { type: 'object' }
            }
        },
        gateRule: {
            type: 'object', additionalProperties: false, required: ['id', 'expression'],
            properties: { id: { type: 'string' }, expression: { type: 'string' }, message: { type: 'string' }, severity: { enum: ['info', 'warning', 'blocker'] } }
        },
        gateConfig: {
            type: 'object', additionalProperties: false, required: ['kind'],
            properties: {
                kind: { enum: ['human', 'deterministic', 'ai', 'policy', 'composite'] }, prompt: { type: 'string' }, expression: { type: 'string' },
                rules: { type: 'array', items: { $ref: '#/$defs/gateRule' } }, children: { type: 'array', items: { $ref: '#/$defs/gateConfig' } },
                combine: { enum: ['all', 'any', 'majority'] }, reviewer: { $ref: '#/$defs/runnerBinding' }, requireEvidence: { type: 'boolean' },
                timeoutMs: { type: 'integer', minimum: 1 }, onTimeout: { enum: ['continue', 'wait', 'fail'] }
            }
        },
        subgraphConfig: {
            type: 'object', additionalProperties: false,
            properties: {
                graphId: { type: 'string' }, graphRef: { type: 'string' }, inline: { $ref: '#' },
                input: { type: 'object', additionalProperties: { type: 'string' } }, output: { type: 'object', additionalProperties: { type: 'string' } }, isolated: { type: 'boolean' }
            }
        },
        contextConfig: {
            type: 'object', additionalProperties: false,
            description: 'Pacote de contexto limitado, carregado por adapter a partir de memoria, estado e arquivos. Declare ao menos uma fonte.',
            properties: {
                query: { type: 'string' }, scopes: { type: 'array', items: { enum: ['ide', 'workspace', 'project', 'workflow', 'run', 'agent'] }, uniqueItems: true },
                statePaths: { type: 'array', items: { type: 'string' }, uniqueItems: true }, filePaths: { type: 'array', items: { type: 'string' }, uniqueItems: true },
                tags: { type: 'array', items: { type: 'string' }, uniqueItems: true }, maxItems: { type: 'integer', minimum: 1, maximum: 1000 }, maxBytes: { type: 'integer', minimum: 1024, maximum: 4194304 },
                outputPath: { type: 'string' }, required: { type: 'boolean' }, scopeId: { type: 'string' }
            }
        },
        commandConfig: {
            type: 'object', additionalProperties: false, required: ['command'],
            description: 'Execucao direta de um executavel com args separados, nunca uma linha interpretada por shell. Efeitos mutaveis exigem idempotencia; so repetem por onError.retry com idempotencyKey.',
            properties: {
                command: { type: 'string', minLength: 1 }, args: { type: 'array', items: { type: 'string' } }, cwd: { type: 'string' },
                timeoutMs: { type: 'integer', minimum: 1 },
                effect: { enum: ['none', 'read', 'write', 'command', 'network', 'message', 'deploy', 'custom'] }, idempotencyKey: { type: 'string' },
                requiredPermissions: { type: 'array', items: { type: 'string' } }
            }
        },
        memoryWriteConfig: {
            type: 'object', additionalProperties: false, required: ['scope', 'candidatesFrom'],
            description: 'Persistencia auditavel de candidatos de memoria. O status e editorial; candidate ou approved so pode ser gravado com receipt humano ligado ao digest e ao destino exato.',
            properties: {
                scope: { enum: ['ide', 'workspace', 'project', 'workflow', 'run', 'agent'] }, candidatesFrom: { type: 'string', minLength: 1 },
                candidateIds: { type: 'array', items: { type: 'string' }, uniqueItems: true }, policy: { const: 'approved-only' }, onEmpty: { enum: ['skip', 'fail'] },
                storeId: { type: 'string' }, kind: { enum: ['fact', 'decision', 'preference', 'instruction', 'summary'] }, outputPath: { type: 'string' }, idempotencyKey: { type: 'string' }, scopeId: { type: 'string' }
            }
        },
        playbookConfig: {
            type: 'object', additionalProperties: false, required: ['playbookId'],
            description: 'Invocacao tipada de playbook externo ou GraphSpec reutilizavel, com mapeamentos explicitos de entrada e saida.',
            properties: {
                playbookId: { type: 'string', minLength: 1 }, graphId: { type: 'string' }, graphRef: { type: 'string' }, inline: { $ref: '#' },
                input: { type: 'object', additionalProperties: { type: 'string' } }, parameters: { type: 'object' }, output: { type: 'object', additionalProperties: { type: 'string' } },
                isolated: { type: 'boolean' }, idempotencyKey: { type: 'string' }
            }
        },
        dynamicParallelConfig: {
            type: 'object', additionalProperties: false, required: ['itemsFrom', 'worker', 'maxItems'],
            description: 'Fan-out dinamico e limitado: avalia uma colecao, injeta cada item no worker embutido e agrega resultados em ordem deterministica.',
            properties: {
                itemsFrom: { type: 'string', minLength: 1 }, itemVariable: { type: 'string' }, worker: { $ref: '#/$defs/node' },
                concurrency: { type: 'integer', minimum: 1 }, maxItems: { type: 'integer', minimum: 1 }, failurePolicy: { enum: ['fail_fast', 'best_effort', 'threshold'] },
                failureThreshold: { type: 'number', minimum: 0 }, joinStrategy: { enum: ['collect', 'best_effort', 'require_all'] }, outputPath: { type: 'string' }
            }
        },
        tournamentConfig: {
            type: 'object', additionalProperties: false, required: ['candidatesFrom', 'judge', 'criteria', 'winnerCount', 'maxComparisons'],
            description: 'Selecao competitiva limitada. O juiz embutido compara apenas candidatos anonimizados e devolve winnerIds validos e scores estruturados.',
            properties: {
                candidatesFrom: { type: 'string', minLength: 1 }, judge: { $ref: '#/$defs/node' }, strategy: { enum: ['single_round', 'bracket', 'round_robin'] },
                criteria: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 }, uniqueItems: true }, winnerCount: { type: 'integer', minimum: 1 },
                maxComparisons: { type: 'integer', minimum: 1 }, tieBreaker: { enum: ['judge_again', 'score_total', 'first_candidate'] }, maxTieRounds: { type: 'integer', minimum: 1 },
                outputPath: { type: 'string' }, blind: { type: 'boolean' }, identityFields: { type: 'array', items: { type: 'string' }, uniqueItems: true }
            }
        },
        tool: {
            type: 'object', additionalProperties: false, required: ['id', 'name', 'command'],
            properties: {
                id: { type: 'string' }, name: { type: 'string' }, command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } },
                cwd: { type: 'string' }, timeoutMs: { type: 'integer', minimum: 1 }, effect: { enum: ['none', 'read', 'write', 'command', 'network', 'message', 'deploy', 'custom'] },
                idempotencyKey: { type: 'string' }, requiredPermissions: { type: 'array', items: { type: 'string' } }
            }
        },
        node: {
            type: 'object', additionalProperties: false, required: ['id', 'type', 'label'],
            properties: {
                id: { type: 'string', minLength: 1 }, type: { enum: AUTHOR_NODE_TYPES }, label: { type: 'string', minLength: 1 },
                description: { type: 'string' }, prompt: { type: 'string' }, condition: { type: 'string' }, next: { type: 'string' },
                tags: { type: 'array', items: { type: 'string' } }, outputs: { type: 'object', additionalProperties: { type: 'string' } },
                provider: { $ref: '#/$defs/runnerBinding' }, runner: { $ref: '#/$defs/runnerBinding' }, tools: { type: 'array', items: { $ref: '#/$defs/tool' } },
                timeoutMs: { type: 'integer', minimum: 1 }, onError: { $ref: '#/$defs/onError' }, needs: { type: 'array', uniqueItems: true, items: { enum: ['code', 'browser', 'media'] } }, toolExecMode: { enum: ['first', 'all'] },
                agentTools: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['use'], properties: { use: { type: 'string', minLength: 1 }, config: { type: 'object' } } } },
                maxToolCalls: { type: 'integer', minimum: 1, maximum: 100 }, budget: { $ref: '#/$defs/budget' }, permissions: { $ref: '#/$defs/permissions' },
                rag: { type: 'object', additionalProperties: false, properties: { markdown: { type: 'string' }, filePath: { type: 'string' }, maxBytes: { type: 'integer', minimum: 1 } } },
                loop: { type: 'object', additionalProperties: false, required: ['bodyStart', 'condition', 'maxIterations'], properties: { bodyStart: { type: 'string' }, condition: { type: 'string' }, maxIterations: { type: 'integer', minimum: 1 }, breakWhen: { type: 'string' } } },
                fork: { type: 'object', additionalProperties: false, required: ['branches', 'join'], properties: { branches: { type: 'array', minItems: 1, items: { type: 'string' } }, join: { type: 'string' }, maxConcurrency: { type: 'integer', minimum: 1 } } },
                join: { type: 'object', additionalProperties: false, required: ['strategy'], properties: { strategy: { enum: ['all', 'any', 'quorum', 'majority'] }, quorum: { type: 'integer', minimum: 1 }, cancelRemaining: { type: 'boolean' }, reducer: { type: 'string' } } },
                gate: { $ref: '#/$defs/gateConfig' },
                gatePrompt: { type: 'string' }, gateDecisions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'label', 'decision'], properties: { id: { type: 'string' }, label: { type: 'string' }, toNodeId: { type: 'string' }, decision: { enum: ['continue', 'wait', 'fail'] }, note: { type: 'string' } } } },
                wait: { type: 'object', additionalProperties: false, required: ['kind'], properties: { kind: { enum: ['duration', 'until', 'event'] }, durationMs: { type: 'integer', minimum: 1 }, until: { type: 'string' }, eventName: { type: 'string' }, correlationKey: { type: 'string' }, timeoutMs: { type: 'integer', minimum: 1 }, onTimeout: { enum: ['continue', 'fail'] } } },
                subgraph: { $ref: '#/$defs/subgraphConfig' }, context: { $ref: '#/$defs/contextConfig' }, command: { $ref: '#/$defs/commandConfig' },
                memoryWrite: { $ref: '#/$defs/memoryWriteConfig' }, playbook: { $ref: '#/$defs/playbookConfig' }, dynamicParallel: { $ref: '#/$defs/dynamicParallelConfig' },
                tournament: { $ref: '#/$defs/tournamentConfig' }, metadata: { type: 'object' },
                ...BLOCK_CONFIG_PROPERTIES, rules: FLOW_STUDIO_RULE_SET_SCHEMA, input: FLOW_STUDIO_INPUT_CONFIG_SCHEMA,
                position: { type: 'object', additionalProperties: false, required: ['x', 'y'], properties: { x: { type: 'number' }, y: { type: 'number' } } }
            }
        },
        edge: {
            type: 'object', additionalProperties: false, required: ['from', 'to'],
            properties: { id: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, guard: { type: 'string' }, outcome: { enum: ['forward', 'back'] }, priority: { type: 'number' }, label: { type: 'string' }, metadata: { type: 'object' } }
        }
    }
};

const validateAuthorGraphSchema = new Ajv2020({ allErrors: true, strict: false }).compile(FLOW_STUDIO_GRAPH_SCHEMA);

/** Uses the same complete GraphSpec contract for manual/API validation and AI authoring. */
export function validateFlowStudioGraphSchema(value: unknown): Array<{ path: string; message: string }> {
    if (validateAuthorGraphSchema(value)) return [];
    return (validateAuthorGraphSchema.errors || []).map(error => ({
        path: error.instancePath || '/',
        message: schemaErrorMessage(error.keyword, error.params, error.message)
    }));
}

/** The node fields ADR-0019 replaced with onError and onFailure; a graph that still has them is told what to use. */
const REMOVED_RETRY_FIELDS = new Set(['retries', 'retryDelayMs', 'continueOnError']);

function schemaErrorMessage(keyword: string, params: Record<string, unknown>, message: string | undefined): string {
    const field = keyword === 'additionalProperties' ? params.additionalProperty : undefined;
    if (typeof field === 'string') return msg(REMOVED_RETRY_FIELDS.has(field) ? 'authoring.removedRetryField' : 'authoring.unknownField', { field });
    return message || msg('authoring.valueInvalid');
}

/** One example trigger per kind, listed in the authoring prompt. */
const TRIGGER_PROMPT_EXAMPLES: FlowStudioTrigger[] = [
    { id: 'every-30m', kind: 'schedule', enabled: true, schedule: { every: '30m', window: { from: '06:00', to: '23:00' }, tz: 'America/Sao_Paulo' }, overlap: 'skip', catchUp: 'once', mode: 'real' },
    { id: 'webhook-1', kind: 'webhook', enabled: true, webhook: { secret: 'ORDERS_WEBHOOK_SECRET', check: 'token' }, overlap: 'queue', mode: 'real' },
    { id: 'folder-1', kind: 'folder', enabled: true, folder: { path: 'inbox', pattern: '*.pdf', moveWhenDone: true }, overlap: 'queue', mode: 'real' },
    { id: 'run-1', kind: 'run', enabled: true, run: { graph: 'other-flow-id', statuses: ['completed'] }, overlap: 'queue', mode: 'real' },
    { id: 'email-1', kind: 'email', enabled: true, email: { host: 'imap.example.com', port: 993, secure: true, user: 'me@example.com', passwordSecret: 'MAIL_PASSWORD', subject: 'invoice' }, overlap: 'queue', mode: 'real' },
    { id: 'git-1', kind: 'git', enabled: true, git: { repository: 'D:/code/app', branch: 'main' }, overlap: 'queue', mode: 'real' },
    { id: 'logon-1', kind: 'logon', enabled: true, overlap: 'skip', mode: 'real' },
    { id: 'telegram-1', kind: 'telegram', enabled: true, telegram: { command: 'report' }, overlap: 'queue', mode: 'real' }
];

export function createFlowStudioAuthorPrompt(request: FlowStudioAuthorRequest): string {
    const catalog = {
        runners: request.availableRunners || [],
        models: request.availableModels || [],
        tools: request.availableTools || [],
        playbooks: request.availablePlaybooks || []
    };
    const mode = request.currentGraph ? 'Revise the existing graph' : 'Create a new graph';
    const language = locale() === 'pt-BR' ? 'Brazilian Portuguese' : 'English';
    return [
        'You are the architect of Flow Studio.',
        `${mode} as a complete GraphSpec ("format": "${FLOW_GRAPH_FORMAT}"), executable and easy to understand.`,
        `Write every user-facing text of the flow (its name, description, labels, messages and dialog titles) in ${language}. Ids, state paths and JSON keys stay as the schema defines them.`,
        [
            'Choose the smallest set of blocks that expresses the intent:',
            '- Input starts the request; Context loads memory, state or files; Agent reasons; Report synthesizes; End finishes.',
            '- Router decides by expression or guards; Transform changes state deterministically; Gate controls approval or policy; Wait suspends for a time or an event.',
            '- Action uses declared tools; Command runs a local program without a shell; Memory Write persists approved memory; Playbook reuses an external capability or another GraphSpec.',
            '- Fork+Join models static branches; Dynamic Parallel processes a collection; Tournament compares alternatives; Loop repeats with a limit; Subgraph composes graphs.'
        ].join('\n'),
        [
            'Required contracts of the specialized blocks:',
            '- Context: declare query, statePaths, filePaths or tags; select the smallest scopes; always limit maxItems and maxBytes; use required=true only if its absence blocks the flow.',
            '- Command: separate command and args; never use a shell, chained operators or inline secrets; restrict cwd, commandPatterns and requiredPermissions. A mutable effect requires idempotencyKey.',
            '- Memory Write: candidatesFrom must point to a FlowStudioMemoryCandidate; policy is approved-only; choose the minimal scope, an explicit onEmpty and a stable idempotency. The runtime persists the revision only with a human receipt bound to the content digest; never treat a textual status as authorization.',
            '- Playbook: use a stable playbookId; choose exactly one implementation (graphId, graphRef, inline or external host); map input and output. An external host requires idempotencyKey.',
            '- Dynamic Parallel: itemsFrom must return an array; declare an embedded worker, itemVariable, concurrency and maxItems; choose failurePolicy, failureThreshold when applicable, joinStrategy and outputPath.',
            '- Tournament: candidatesFrom must return at least two items; declare an embedded judge, objective criteria, strategy, winnerCount and maxComparisons. The judge must return JSON with allowed winnerIds, scores, reason and evidence; define a bounded tie-break.'
        ].join('\n'),
        ['Connector and dialog blocks (config under the key named like the type):', ...BLOCK_HANDLERS.map(handler => `- ${handler.authoring.summary} Example ${handler.configKey}: ${JSON.stringify(handler.authoring.example)}`)].join('\n'),
        [
            'No-code conditions and schedules:',
            `- Router: prefer "rules" { combine: "all" | "any", items: [{ path, op, value }] } over a hand-written condition; paths are state paths, op is one of exists, notExists, eq, ne, gt, gte, lt, lte, contains, lengthGt, lengthEq, matches. The condition is generated from the rules; route with edge guards "condition === true" and "condition === false". Example rules: ${JSON.stringify({ combine: 'all', items: [{ path: 'news.fresh', op: 'lengthGt', value: 0 }] })}`,
            '- A flow that must run by itself declares graph "triggers": each has id, kind, enabled, overlap ("skip" | "queue" | "cancel"), mode ("real" | "simulate"), optional inputPreset, budget and notifyOn, and the fields of its kind under a key named like the kind. The run receives the event as input.event. One example per kind:',
            ...TRIGGER_PROMPT_EXAMPLES.map(example => `  - ${example.kind}: ${JSON.stringify(example)}`),
            '- The Entry block (type input) declares what a run needs in input.schema (JSON Schema properties with title, default and x-flow-widget "textarea" or "file").'
        ].join('\n'),
        [
            'Limits, safety and state:',
            '- Every Loop has maxIterations; every fan-out has maxItems and concurrency; every tournament has maxComparisons; every effect and external call has a timeout.',
            '- Mutable effects (write, command, network, message, deploy, custom) declare effect, idempotencyKey and requiredPermissions; they may retry only with that key.',
            `- Needs: an agent node may declare "needs" ("code", "browser", "media") when its task requires writing and running code, a browser or media tools; bind it to the codex or opencode runner.`,
            `- Errors: any node may declare "onError" { retry?: { times, delayMs, backoff: "fixed" | "exponential" }, then: "stop" | "continue" | "goto", goto?: <node id>, output?: <object merged into the state on continue> }. Default: no retry, then "stop". "goto" moves to that node with error { message, nodeId, attempts } in the state. Example: ${JSON.stringify({ retry: { times: 2, delayMs: 2000, backoff: 'exponential' }, then: 'goto', goto: 'report-problem' })}`,
            `- A graph may declare "onFailure" { notify?: ["windows" | "telegram" | "email"], email?: { to: [addresses] }, startFlow?: <another graph id> }; it runs after a run has failed, and startFlow receives the failed run as input.event { runId, graphId, error, state }. Example: ${JSON.stringify({ notify: ['telegram'], startFlow: 'incident-report' })}`,
            '- Graph and node permissions intersect: a node never widens the global policy. Use minimal allowlists for commands, directories and hosts.',
            '- Create a global budget of steps, duration, cost, tokens and parallelism; add node budgets where the risk justifies them.',
            '- Use simple, safe state paths, explicit outputs, namespaces and reducers when branches can write together. Avoid hidden state and unbounded cycles.'
        ].join('\n'),
        'Each Agent, Report and AI judge or worker chooses provider, model or profile and reasoningEffort per node according to the intelligence needed, cost and latency. Attach RAG by markdown or filePath when there is a persistent instruction, and expose only the tools needed.',
        'Never invent runners, models, profiles, tools or playbooks when a catalog was given. If a capability is missing, record the need in assumptions instead of making up an id. Do not run, publish or approve effects: only propose the reviewable graph.',
        'Ensure unique ids, an existing start, reachable edges and a configuration compatible with the schema. Prefer short labels and useful descriptions; complexity stays inside the contextual block, not spread over an excessive panel.',
        'Answer only JSON in the form {"graph": GraphSpec, "summary": string, "assumptions": string[]}.',
        `User request:\n${request.instruction.trim()}`,
        request.constraints?.length ? `Constraints:\n- ${request.constraints.join('\n- ')}` : '',
        `Available catalog:\n${JSON.stringify(catalog, null, 2)}`,
        request.currentGraph ? `Current graph:\n${JSON.stringify(request.currentGraph, null, 2)}` : ''
    ].filter(Boolean).join('\n\n');
}

export async function authorFlowStudioGraph(request: FlowStudioAuthorRequest, adapter: FlowStudioAuthorAdapter, signal?: AbortSignal): Promise<FlowStudioAuthorResult> {
    if (!request.instruction?.trim()) throw new Error(msg('authoring.instructionRequired'));
    const raw = await adapter({ request, systemPrompt: createFlowStudioAuthorPrompt(request), schema: FLOW_STUDIO_GRAPH_SCHEMA, signal });
    const parsed = parseAuthorPayload(raw);
    const proposed = (parsed.graph || parsed) as FlowStudioGraph;
    if (!validateAuthorGraphSchema(proposed)) {
        const details = (validateAuthorGraphSchema.errors || []).map(error => `${error.instancePath || '/'} ${error.message || msg('authoring.invalid')}`).join('; ');
        throw new Error(msg('authoring.outsideSchema', { details }));
    }
    // Routers with rules get their generated condition; invalid rules are left for the validator to report.
    let graph = proposed;
    try { graph = applyGraphRules(proposed); } catch { /* reported below as rules.invalid */ }
    const validation = validateFlowStudioGraph(graph);
    if (!validation.valid) {
        throw new Error(msg('authoring.graphInvalid', { errors: validation.errors.map(issue => `${issue.path}: ${issue.message}`).join('; ') }));
    }
    return {
        graph,
        summary: typeof parsed.summary === 'string' ? parsed.summary : undefined,
        assumptions: Array.isArray(parsed.assumptions) ? parsed.assumptions.filter((item): item is string => typeof item === 'string') : undefined,
        validation,
        raw
    };
}

function parseAuthorPayload(raw: unknown): Record<string, unknown> {
    if (isRecord(raw)) return raw;
    if (typeof raw !== 'string') throw new Error(msg('authoring.notJson'));
    const source = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const parsed = JSON.parse(source) as unknown;
    if (!isRecord(parsed)) throw new Error(msg('authoring.notObject'));
    return parsed;
}

function describeRules(rules: FlowStudioRuleSet): string {
    const parts = rules.items.map(rule => t(`authoring.rule.${rule.op}`, { path: rule.path, value: rule.value === undefined ? '' : JSON.stringify(rule.value) }));
    return parts.join(` ${t(rules.combine === 'any' ? 'authoring.rule.or' : 'authoring.rule.and')} `);
}

function hostOf(url: string | undefined): string {
    try { return new URL(String(url)).host || String(url); } catch { return String(url); }
}

/** What one step does, in a short localized phrase. */
function describeStep(node: FlowStudioNode): string {
    switch (node.type) {
        case 'router': return node.rules?.items.length ? t('authoring.type.routerRules', { rules: describeRules(node.rules) }) : t('authoring.type.router');
        case 'command': return t('authoring.type.command', { command: [node.command?.command, ...(node.command?.args || [])].filter(Boolean).join(' ') });
        case 'http': return t('authoring.type.http', { host: hostOf(node.http?.url) });
        case 'rss': return t('authoring.type.rss', { count: node.rss?.feeds.length ?? 0 });
        case 'store': return t('authoring.type.store', { collection: node.store?.collection ?? '', operation: node.store?.operation ?? '' });
        case 'chart': return t('authoring.type.chart', { kind: node.chart?.kind ?? '' });
        case 'notify': return t('authoring.type.notify', { channels: (node.notify?.channels || []).join(', ') });
        case 'dialog': return t('authoring.type.dialog', { title: node.dialog?.title ?? node.label, actions: (node.dialog?.actions || []).map(action => action.label).join(', ') });
        case 'mcp': return t('authoring.type.mcp', { tool: node.mcp?.tool ?? '', server: node.mcp?.server ?? '' });
        default: {
            const key = `authoring.type.${node.type}`;
            const text = t(key);
            return text === key ? t('authoring.type.other', { type: node.type }) : text;
        }
    }
}

/** The steps reachable from `start`, in the order a reader meets them. */
function stepsInOrder(graph: FlowStudioGraph): FlowStudioNode[] {
    const byId = new Map(graph.nodes.map(node => [node.id, node]));
    const seen = new Set<string>();
    const ordered: FlowStudioNode[] = [];
    const queue = [graph.start];
    while (queue.length) {
        const id = queue.shift() as string;
        const node = byId.get(id);
        if (!node || seen.has(id)) continue;
        seen.add(id);
        ordered.push(node);
        queue.push(...[
            node.next, node.loop?.bodyStart, ...(node.fork?.branches || []), node.fork?.join,
            ...(node.gateDecisions || []).map(item => item.toNodeId), ...(node.dialog?.actions || []).map(action => action.next),
            ...graph.edges.filter(edge => edge.from === id).sort((left, right) => (left.priority ?? 0) - (right.priority ?? 0)).map(edge => edge.to)
        ].filter((item): item is string => Boolean(item)));
    }
    return ordered;
}

/** One sentence saying what starts the flow, per trigger kind. */
function describeTrigger(trigger: FlowStudioTrigger, graph: FlowStudioGraph): string {
    switch (trigger.kind) {
        case 'schedule': {
            const schedule = trigger.schedule;
            const window = schedule.window ? t('authoring.outline.window', { from: schedule.window.from, to: schedule.window.to }) : '';
            return schedule.every
                ? t('authoring.outline.triggerEvery', { every: schedule.every, window, tz: schedule.tz })
                : t('authoring.outline.triggerCron', { cron: schedule.cron ?? '', window, tz: schedule.tz });
        }
        case 'webhook': return t('authoring.outline.triggerWebhook', { id: trigger.id });
        case 'folder': return t('authoring.outline.triggerFolder', { path: trigger.folder.path });
        case 'run': return t('authoring.outline.triggerRun', { graph: trigger.run.graph });
        case 'email': return t('authoring.outline.triggerEmail', { mailbox: trigger.email.mailbox || 'INBOX', user: trigger.email.user });
        case 'git': return t('authoring.outline.triggerGit', { branch: trigger.git.branch, repository: trigger.git.repository });
        case 'logon': return t('authoring.outline.triggerLogon');
        case 'telegram': return t('authoring.outline.triggerTelegram', { command: trigger.telegram?.command || graph.id });
    }
}

/**
 * A plain-text outline of a flow in the current locale, built without a model: what starts it, what it asks for,
 * its steps in order, where it waits for a person and which sites it may reach. `explainFlow` falls back to it.
 */
export function describeFlowStudioGraph(graph: FlowStudioGraph): string {
    const lines: string[] = [graph.name];
    if (graph.description?.trim()) lines.push(graph.description.trim());
    const triggers = graph.triggers || [];
    const active = triggers.filter(trigger => trigger.enabled);
    for (const trigger of active) lines.push(describeTrigger(trigger, graph));
    if (!active.length) lines.push(t(triggers.length ? 'authoring.outline.triggerOff' : 'authoring.outline.manual'));
    const fields = entryFields(entrySchema(graph)).map(field => typeof field.schema.title === 'string' ? field.schema.title : field.name);
    lines.push(fields.length ? t('authoring.outline.input', { fields: fields.join(', ') }) : t('authoring.outline.inputNone'));
    const steps = stepsInOrder(graph);
    lines.push('', t('authoring.outline.steps'));
    steps.forEach((node, index) => lines.push(t('authoring.outline.step', { index: index + 1, label: node.label, what: describeStep(node) })));
    const waits = steps.filter(node => node.type === 'dialog' || node.type === 'gate').map(node => node.label);
    const hosts = [...new Set([...(graph.permissions?.networkHosts || []), ...graph.nodes.flatMap(node => node.permissions?.networkHosts || [])])];
    if (waits.length || hosts.length) lines.push('');
    if (waits.length) lines.push(t('authoring.outline.waits', { labels: waits.join(', ') }));
    if (hosts.length) lines.push(t('authoring.outline.network', { hosts: hosts.join(', ') }));
    return lines.join('\n');
}

/** The prompt that asks a model to explain a flow in plain words, in the current locale. */
export function createExplainFlowPrompt(graph: FlowStudioGraph): string {
    const language = locale() === 'pt-BR' ? 'Brazilian Portuguese' : 'English';
    return [
        'You explain Flow automations to people who do not program.',
        `Write plain text in ${language}: short paragraphs or a numbered list, no Markdown tables, no code, no JSON field names unless they help.`,
        'Say what starts the flow, what it asks for, each step in order, where it stops to ask a person, what leaves the computer (sites it reads, messages it sends) and what it produces.',
        'Do not invent steps that are not in the flow. Answer only JSON {"explanation": string}.',
        `Outline built from the flow:\n${describeFlowStudioGraph(graph)}`,
        `Flow (GraphSpec):\n${JSON.stringify(graph, null, 2)}`
    ].join('\n\n');
}

/**
 * "Explain this flow": plain text in the current locale. With an author adapter the model writes the explanation;
 * without one, or when the model answers nothing usable, the deterministic outline is returned.
 */
export async function explainFlow(graph: FlowStudioGraph, adapter?: FlowStudioAuthorAdapter, signal?: AbortSignal): Promise<string> {
    if (!adapter) return describeFlowStudioGraph(graph);
    const raw = await adapter({
        request: { instruction: 'Explain this flow.', currentGraph: graph },
        systemPrompt: createExplainFlowPrompt(graph),
        schema: { type: 'object', additionalProperties: false, required: ['explanation'], properties: { explanation: { type: 'string' } } },
        signal
    });
    let text: unknown = raw;
    if (typeof raw === 'string') {
        try { text = parseAuthorPayload(raw); } catch { text = raw; }
    }
    if (isRecord(text)) text = text.explanation;
    return typeof text === 'string' && text.trim() ? text.trim() : describeFlowStudioGraph(graph);
}

/** Words of an instruction that select a block in simulated authoring (matched case-insensitively). */
const SIMULATED_BLOCK_WORDS: Record<string, string[]> = {
    http: ['http', 'api', 'site', 'page', 'página'],
    rss: ['rss', 'feed', 'news', 'notícia', 'noticia'],
    store: ['store', 'data', 'dados', 'collection', 'coleção'],
    chart: ['chart', 'gráfico', 'grafico'],
    notify: ['notify', 'notification', 'notifica', 'telegram', 'email'],
    dialog: ['dialog', 'diálogo', 'form', 'review', 'revis', 'approv', 'aprov'],
    mcp: ['mcp', 'connector', 'conector']
};

/**
 * A deterministic author adapter for simulated mode: no model is called. It drafts Entry, one node per block
 * the instruction names (configured with the block's documented example) and End, with the network hosts and
 * permissions the examples need. The draft is a proposal like any other: it is returned, never saved.
 */
export function createSimulatedAuthorAdapter(): FlowStudioAuthorAdapter {
    return async ({ request }) => {
        const instruction = request.instruction.toLocaleLowerCase();
        const picked = BLOCK_HANDLERS.filter(handler => (SIMULATED_BLOCK_WORDS[handler.type] || [handler.type]).some(word => instruction.includes(word)));
        const handlers = picked.length ? picked : BLOCK_HANDLERS.filter(handler => handler.type === 'rss');
        const ids = ['start', ...handlers.map(handler => handler.type), 'end'];
        const nodes: FlowStudioNode[] = [
            { id: 'start', type: 'input', label: t('authoring.simulated.start'), next: ids[1] },
            ...handlers.map((handler, index) => ({
                id: handler.type,
                type: handler.type,
                label: t(`authoring.blockName.${handler.type}`),
                [handler.configKey]: JSON.parse(JSON.stringify(handler.authoring.example)) as unknown,
                next: ids[index + 2]
            }) as FlowStudioNode),
            { id: 'end', type: 'end', label: t('authoring.simulated.end') }
        ];
        const hosts = new Set<string>();
        const allow = new Set<string>();
        for (const node of nodes) {
            const urls = [node.http?.url, ...(node.rss?.feeds || [])].filter((url): url is string => Boolean(url));
            for (const url of urls) { hosts.add(hostOf(url)); allow.add('tool:network'); }
            if (node.mcp) allow.add(`tool:${node.mcp.permission}`);
        }
        const graph: FlowStudioGraph = {
            format: FLOW_GRAPH_FORMAT,
            id: 'simulated-draft',
            name: request.currentGraph?.name || t('authoring.simulated.name'),
            start: 'start',
            nodes,
            edges: [],
            budget: { maxSteps: 50, maxDurationMs: 600_000 },
            ...(allow.size || hosts.size ? { permissions: { ...(allow.size ? { allow: [...allow] } : {}), ...(hosts.size ? { networkHosts: [...hosts] } : {}) } } : {})
        };
        return {
            graph,
            summary: t('authoring.simulated.summary', { blocks: handlers.map(handler => handler.type).join(', ') }),
            assumptions: [t('authoring.simulated.assumption')]
        };
    };
}
