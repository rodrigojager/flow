import type { FLOW_GRAPH_FORMAT } from './formats';
import type { Recipe, RunResult } from '@jgenui/core';

export type FlowStudioNodeType =
  | 'input'
  | 'context'
  | 'agent'
  | 'playbook'
  | 'action'
  | 'command'
  | 'memory_write'
  | 'router'
  | 'fork'
  | 'dynamic_parallel'
  | 'tournament'
  | 'join'
  | 'gate'
  | 'wait'
  | 'subgraph'
  | 'loop'
  | 'transform'
  | 'report'
  | 'end'
  | FlowStudioBlockNodeType;

/** Node types served by a registered block handler (see `blocks/index.ts`). */
export type FlowStudioBlockNodeType = 'http' | 'rss' | 'store' | 'chart' | 'notify' | 'dialog' | 'mcp'
  | 'panel' | 'documents' | 'extract' | 'generate_document' | 'knowledge' | 'database';

/** The node field holding a block's config: the type, except `generateDocument`. */
export type FlowStudioBlockConfigKey = Exclude<FlowStudioBlockNodeType, 'generate_document'> | 'generateDocument';

/** Default and ceiling of the tool calls of one agent step (ADR-0017). */
export const FLOW_AGENT_MAX_TOOL_CALLS = 20;
/** Default number of screens a run may generate (ADR-0002); the graph budget's `maxGeneratedScreens` changes it. */
export const FLOW_MAX_GENERATED_SCREENS = 5;
/** Tools that show a generated screen instead of running a block. */
export const FLOW_SCREEN_TOOLS = ['ask_person', 'show_panel'] as const;
/** A block run as a tool reads the model's input here and writes its result here, in a scratch copy of the state. */
export const FLOW_TOOL_INPUT_PATH = 'toolInput';
export const FLOW_TOOL_RESULT_PATH = 'toolResult';

/** The node types the engine runs itself; every other type is dispatched to `BLOCK_HANDLERS`. */
export const FLOW_STUDIO_CORE_NODE_TYPES: readonly FlowStudioNodeType[] = [
  'input', 'context', 'agent', 'playbook', 'action', 'command', 'memory_write',
  'router', 'fork', 'dynamic_parallel', 'tournament', 'join', 'gate',
  'wait', 'subgraph', 'loop', 'transform', 'report', 'end'
];

export type FlowStudioReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh';
export type FlowStudioServiceTier = 'default' | 'fast' | 'flex';
export type FlowStudioRunStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'waiting';
export type FlowStudioGateDecision = 'continue' | 'wait' | 'fail';
export type FlowStudioDirection = 'forward' | 'back';
export type FlowStudioRunnerKind = 'flow' | 'llm' | 'codex' | 'opencode' | 'command' | 'http' | 'mcp' | 'worker';
export type FlowStudioRunnerCapability =
  | 'text'
  | 'reasoning'
  | 'tools'
  | 'vision'
  | 'files'
  | 'structured-output'
  | 'streaming'
  | 'sessions'
  | 'subagents';

export interface FlowStudioRunnerBinding {
  runnerId?: string;
  providerId: string;
  modelId?: string;
  profileId?: string;
  reasoningEffort?: FlowStudioReasoningEffort;
  serviceTier?: FlowStudioServiceTier;
  timeoutMs?: number;
  sessionId?: string;
  command?: string;
  requiredCapabilities?: FlowStudioRunnerCapability[];
  fallbacks?: FlowStudioRunnerBinding[];
}

/** Kept as the public name used by provider-oriented integrations. */
export type FlowStudioProviderBinding = FlowStudioRunnerBinding;

export interface FlowStudioModelProfile {
  id: string;
  name: string;
  providerId: string;
  modelId: string;
  runnerId?: string;
  description?: string;
  command?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  costPerMTokPrompt?: number;
  costPerMTokOutput?: number;
  tags?: string[];
  capabilities?: FlowStudioRunnerCapability[];
  reasonDefault?: FlowStudioReasoningEffort;
  serviceTierDefault?: FlowStudioServiceTier;
}

export interface FlowStudioRunnerDefinition {
  id: string;
  name: string;
  kind: FlowStudioRunnerKind;
  providerId?: string;
  command?: string;
  endpoint?: string;
  capabilities: FlowStudioRunnerCapability[];
  models?: string[];
  metadata?: Record<string, unknown>;
}

export interface FlowStudioToolBinding {
  id: string;
  name: string;
  command: string;
  args?: string[];
  cwd?: string;
  timeoutMs?: number;
  effect?: FlowStudioEffectKind;
  idempotencyKey?: string;
  requiredPermissions?: string[];
}

export interface FlowStudioToolDecision {
  id: string;
  label: string;
  toNodeId?: string;
  decision: FlowStudioGateDecision;
  note?: string;
}

export interface FlowStudioRagAttachment {
  markdown?: string;
  filePath?: string;
  maxBytes?: number;
}

export interface FlowStudioLoopControl {
  bodyStart: string;
  condition: string;
  maxIterations: number;
  breakWhen?: string;
}

export type FlowStudioJoinStrategy = 'all' | 'any' | 'quorum' | 'majority';

export interface FlowStudioForkConfig {
  branches: string[];
  join: string;
  maxConcurrency?: number;
}

export interface FlowStudioJoinConfig {
  strategy: FlowStudioJoinStrategy;
  quorum?: number;
  cancelRemaining?: boolean;
  reducer?: string;
}

export type FlowStudioGateKind = 'human' | 'deterministic' | 'ai' | 'policy' | 'composite';

export interface FlowStudioGateRule {
  id: string;
  expression: string;
  message?: string;
  severity?: 'info' | 'warning' | 'blocker';
}

export interface FlowStudioGateConfig {
  kind: FlowStudioGateKind;
  prompt?: string;
  expression?: string;
  rules?: FlowStudioGateRule[];
  children?: FlowStudioGateConfig[];
  combine?: 'all' | 'any' | 'majority';
  reviewer?: FlowStudioRunnerBinding;
  requireEvidence?: boolean;
  timeoutMs?: number;
  onTimeout?: FlowStudioGateDecision;
}

export type FlowStudioWaitKind = 'duration' | 'until' | 'event';

export interface FlowStudioWaitConfig {
  kind: FlowStudioWaitKind;
  durationMs?: number;
  until?: string;
  eventName?: string;
  correlationKey?: string;
  timeoutMs?: number;
  onTimeout?: 'continue' | 'fail';
}

export interface FlowStudioSubgraphConfig {
  graphId?: string;
  graphRef?: string;
  inline?: FlowStudioGraph;
  input?: Record<string, string>;
  output?: Record<string, string>;
  isolated?: boolean;
}

export type FlowStudioMemoryScope = 'ide' | 'workspace' | 'project' | 'workflow' | 'run' | 'agent';

export interface FlowStudioContextConfig {
  query?: string;
  scopes?: FlowStudioMemoryScope[];
  statePaths?: string[];
  filePaths?: string[];
  tags?: string[];
  maxItems?: number;
  maxBytes?: number;
  outputPath?: string;
  required?: boolean;
  scopeId?: string;
}

export interface FlowStudioCommandConfig {
  command: string;
  args?: string[];
  cwd?: string;
  timeoutMs?: number;
  effect?: FlowStudioEffectKind;
  idempotencyKey?: string;
  requiredPermissions?: string[];
}

export interface FlowStudioMemoryWriteConfig {
  scope: FlowStudioMemoryScope;
  candidatesFrom: string;
  candidateIds?: string[];
  policy?: 'approved-only';
  onEmpty?: 'skip' | 'fail';
  storeId?: string;
  kind?: 'fact' | 'decision' | 'preference' | 'instruction' | 'summary';
  outputPath?: string;
  idempotencyKey?: string;
  scopeId?: string;
}

export interface FlowStudioPlaybookConfig {
  playbookId: string;
  graphId?: string;
  graphRef?: string;
  inline?: FlowStudioGraph;
  input?: Record<string, string>;
  parameters?: Record<string, unknown>;
  output?: Record<string, string>;
  isolated?: boolean;
  idempotencyKey?: string;
}

export type FlowStudioDynamicParallelFailurePolicy = 'fail_fast' | 'best_effort' | 'threshold';
export type FlowStudioDynamicParallelJoinStrategy = 'collect' | 'best_effort' | 'require_all';

export interface FlowStudioDynamicParallelConfig {
  itemsFrom: string;
  itemVariable?: string;
  worker: FlowStudioNode;
  concurrency?: number;
  maxItems?: number;
  failurePolicy?: FlowStudioDynamicParallelFailurePolicy;
  failureThreshold?: number;
  joinStrategy?: FlowStudioDynamicParallelJoinStrategy;
  outputPath?: string;
}

export type FlowStudioTournamentStrategy = 'single_round' | 'bracket' | 'round_robin';
export type FlowStudioTournamentTieBreaker = 'judge_again' | 'score_total' | 'first_candidate';

export interface FlowStudioTournamentConfig {
  candidatesFrom: string;
  judge: FlowStudioNode;
  strategy?: FlowStudioTournamentStrategy;
  criteria?: string[];
  winnerCount?: number;
  maxComparisons?: number;
  tieBreaker?: FlowStudioTournamentTieBreaker;
  maxTieRounds?: number;
  outputPath?: string;
  blind?: boolean;
  identityFields?: string[];
}

export type FlowStudioReducerKind = 'replace' | 'merge' | 'append' | 'sum' | 'min' | 'max' | 'first' | 'last' | 'custom';

export interface FlowStudioReducerSpec {
  kind: FlowStudioReducerKind;
  expression?: string;
}

export interface FlowStudioStateNamespace {
  description?: string;
  schema?: Record<string, unknown>;
  initial?: FlowStudioContext;
  reducer?: FlowStudioReducerSpec;
}

export interface FlowStudioStateSpec {
  namespaces?: Record<string, FlowStudioStateNamespace>;
  initial?: FlowStudioContext;
  strictWrites?: boolean;
}

export interface FlowStudioPermissionSpec {
  allow?: string[];
  deny?: string[];
  requireApproval?: string[];
  fileRoots?: string[];
  networkHosts?: string[];
  commandPatterns?: string[];
}

export interface FlowStudioBudgetSpec {
  maxSteps?: number;
  maxDurationMs?: number;
  maxCostUsd?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  maxParallelism?: number;
  /** Read on the graph only; default FLOW_MAX_GENERATED_SCREENS. */
  maxGeneratedScreens?: number;
}

export interface FlowStudioHttpConfig {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** May contain {{state.path}} placeholders. */
  url: string;
  headers?: Record<string, string>;
  auth?: { vaultKey: string; scheme: 'bearer' | 'header' | 'basic'; header?: string };
  body?: string | Record<string, unknown>;
  /** text = page text extracted from HTML. */
  responseAs: 'json' | 'text' | 'file';
  extract?: { jsonPath?: string; css?: string; attr?: string };
  /** When responseAs = file, inside the run's artifact folder. */
  fileName?: string;
  outputPath: string;
}

export type FlowStudioRssField = 'title' | 'link' | 'published' | 'summary' | 'source' | 'author';

export interface FlowStudioRssConfig {
  feeds: string[];
  maxItems?: number;
  sinceLastRun?: boolean;
  discover?: boolean;
  fields?: FlowStudioRssField[];
  outputPath: string;
}

export type FlowStudioRuleOperator =
  | 'exists' | 'notExists' | 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'lengthGt' | 'lengthEq' | 'matches';

/** No-code condition; compiled to the existing `condition` expression of a router. */
export interface FlowStudioRuleSet {
  combine: 'all' | 'any';
  items: Array<{ path: string; op: FlowStudioRuleOperator; value?: unknown }>;
}

export interface FlowStudioStoreConfig {
  collection: string;
  operation: 'insert' | 'find' | 'filterNew' | 'update' | 'remove';
  key?: string;
  from?: string;
  where?: FlowStudioRuleSet;
  retentionDays?: number;
  outputPath?: string;
}

export interface FlowStudioChartConfig {
  kind: 'bar' | 'line' | 'pie' | 'area' | 'table';
  data: string;
  groupBy?: string;
  value?: 'count' | string;
  series?: string;
  title?: string;
  formats: Array<'png' | 'svg' | 'html'>;
  width?: number;
  height?: number;
  outputPath: string;
}

export type FlowStudioNotifyChannel = 'windows' | 'telegram' | 'email';

export interface FlowStudioNotifyAction {
  id: string;
  label: string;
  opens: 'panel' | 'dialog' | 'url';
  url?: string;
}

export interface FlowStudioNotifyConfig {
  channels: FlowStudioNotifyChannel[];
  title: string;
  body: string;
  attach?: string[];
  actions?: FlowStudioNotifyAction[];
  when: 'always' | 'changes' | 'failure';
  changesFrom?: string;
  email?: { to: string[] };
}

/** Component list and data model of the pinned A2UI subset (ADR-0003). */
export interface A2uiSurface {
  components: Array<Record<string, unknown>>;
  dataModel?: Record<string, unknown>;
}

export type FlowStudioDialogShowKind = 'text' | 'markdown' | 'image' | 'video' | 'audio' | 'table' | 'chart' | 'diff' | 'pdf' | 'html';
export type FlowStudioDialogChannel = 'app' | 'studio' | 'telegram' | 'cli';

export interface FlowStudioDialogAction {
  id: string;
  label: string;
  style?: 'primary' | 'danger' | 'default';
  next?: string;
  decision?: 'continue' | 'fail';
  skipValidation?: boolean;
}

export interface FlowStudioDialogConfig {
  /** Placeholders allowed. */
  title: string;
  message?: string;
  /** Each `from` is a state path or an artifact reference. */
  show?: Array<{ kind: FlowStudioDialogShowKind; from: string; title?: string }>;
  surface: A2uiSurface;
  actions: FlowStudioDialogAction[];
  channels: FlowStudioDialogChannel[];
  timeoutMs?: number;
  /** Action id chosen when the dialog times out. */
  onTimeout?: string;
  /** Receives { action, data, by, at, channel }. */
  outputPath: string;
}

export interface FlowStudioMcpConfig {
  server: string;
  tool: string;
  args?: Record<string, string>;
  permission: 'read' | 'write' | 'network';
  outputPath: string;
  /** State path of an object laid over `args` (tool calls). */
  argsFrom?: string;
}

export interface FlowStudioTriggerSchedule {
  /** "30m", "1h", "1d"; or use cron. */
  every?: string;
  /** 5-field cron; generated from every/window/days when absent. */
  cron?: string;
  /** "06:00" .. "23:00", local to tz. */
  window?: { from: string; to: string };
  /** 0 = Sunday .. 6. */
  days?: number[];
  /** IANA time zone, default from the system. */
  tz: string;
}

/** Every kind of trigger the daemon handles; the fields of a kind live under a key named like the kind. */
export const FLOW_STUDIO_TRIGGER_KINDS = ['schedule', 'webhook', 'folder', 'run', 'email', 'git', 'logon', 'telegram'] as const;
export type FlowStudioTriggerKind = typeof FLOW_STUDIO_TRIGGER_KINDS[number];

/** The fields every kind of trigger has. */
export interface FlowStudioTriggerBase {
  id: string;
  enabled: boolean;
  /** Required when the Entry schema has required fields without defaults. */
  inputPreset?: string;
  overlap: 'skip' | 'queue' | 'cancel';
  mode: 'real' | 'simulate';
  /** Per run; cannot exceed the graph budget. */
  budget?: FlowStudioBudgetSpec;
  notifyOn?: Array<'failure' | 'needs-you'>;
}

export interface FlowStudioScheduleTrigger extends FlowStudioTriggerBase {
  kind: 'schedule';
  schedule: FlowStudioTriggerSchedule;
  catchUp: 'ignore' | 'once';
}

export interface FlowStudioWebhookTriggerConfig {
  /** Vault name of the shared secret. */
  secret: string;
  check: 'token' | 'hmac-sha256';
  /** token: default 'X-Flow-Token' (or the `token` query parameter); hmac-sha256: required. */
  header?: string;
  /** Text before the signature, e.g. 'sha256='. */
  prefix?: string;
  /** Default 'hex'. */
  encoding?: 'hex' | 'base64';
  /** Default ['POST']. */
  methods?: Array<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'>;
}
export interface FlowStudioWebhookTrigger extends FlowStudioTriggerBase { kind: 'webhook'; webhook: FlowStudioWebhookTriggerConfig }

export interface FlowStudioFolderTriggerConfig { path: string; pattern?: string; includeExisting?: boolean; moveWhenDone?: boolean; recursive?: boolean }
export interface FlowStudioFolderTrigger extends FlowStudioTriggerBase { kind: 'folder'; folder: FlowStudioFolderTriggerConfig }

/** `statuses` default: ['completed']. */
export interface FlowStudioRunFinishedTriggerConfig { graph: string; statuses?: Array<'completed' | 'failed' | 'cancelled'> }
export interface FlowStudioRunFinishedTrigger extends FlowStudioTriggerBase { kind: 'run'; run: FlowStudioRunFinishedTriggerConfig }

export interface FlowStudioEmailTriggerConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  /** Vault name of the password. */
  passwordSecret: string;
  /** Default 'INBOX'. */
  mailbox?: string;
  from?: string;
  subject?: string;
  /** Default true. */
  markRead?: boolean;
}
export interface FlowStudioEmailTrigger extends FlowStudioTriggerBase { kind: 'email'; email: FlowStudioEmailTriggerConfig }

export interface FlowStudioGitTriggerConfig { repository: string; branch: string }
export interface FlowStudioGitTrigger extends FlowStudioTriggerBase { kind: 'git'; git: FlowStudioGitTriggerConfig }

export interface FlowStudioLogonTrigger extends FlowStudioTriggerBase { kind: 'logon' }

/** `command` default: the graph id. */
export interface FlowStudioTelegramTriggerConfig { command?: string }
export interface FlowStudioTelegramTrigger extends FlowStudioTriggerBase { kind: 'telegram'; telegram?: FlowStudioTelegramTriggerConfig }

export type FlowStudioTrigger = FlowStudioScheduleTrigger | FlowStudioWebhookTrigger | FlowStudioFolderTrigger
  | FlowStudioRunFinishedTrigger | FlowStudioEmailTrigger | FlowStudioGitTrigger | FlowStudioLogonTrigger | FlowStudioTelegramTrigger;
export type FlowStudioTriggerOf<K extends FlowStudioTriggerKind> = Extract<FlowStudioTrigger, { kind: K }>;

/** What a node does when its work fails (ADR-0019). `then` default: 'stop'. */
export interface FlowStudioOnError {
  retry?: { times: number; delayMs: number; backoff?: 'fixed' | 'exponential' };
  then?: 'stop' | 'continue' | 'goto';
  /** Node id; required when `then` is 'goto'. */
  goto?: string;
  /** Deep-merged into the state when `then` is 'continue'. */
  output?: Record<string, unknown>;
}

/** What the run's host does once a run of the graph has failed (ADR-0019). */
export interface FlowStudioOnFailure {
  notify?: FlowStudioNotifyChannel[];
  email?: { to: string[] };
  /** Graph id of a flow in the same workspace, started with the failed run as `input.event`. */
  startFlow?: string;
}

/** A runner ability a node needs; only the Codex and OpenCode runners have them. */
export type FlowStudioNodeNeed = 'code' | 'browser' | 'media';

export interface FlowStudioNode {
  id: string;
  type: FlowStudioNodeType;
  label: string;
  description?: string;
  prompt?: string;
  condition?: string;
  rag?: FlowStudioRagAttachment;
  provider?: FlowStudioProviderBinding;
  runner?: FlowStudioRunnerBinding;
  tools?: FlowStudioToolBinding[];
  outputs?: Record<string, string>;
  tags?: string[];
  next?: string;
  timeoutMs?: number;
  onError?: FlowStudioOnError;
  /** Runner abilities the node needs; validation warns when its runner may lack them. */
  needs?: FlowStudioNodeNeed[];
  toolExecMode?: 'first' | 'all';
  loop?: FlowStudioLoopControl;
  gate?: FlowStudioGateConfig;
  gatePrompt?: string;
  gateDecisions?: FlowStudioToolDecision[];
  fork?: FlowStudioForkConfig;
  join?: FlowStudioJoinConfig;
  wait?: FlowStudioWaitConfig;
  subgraph?: FlowStudioSubgraphConfig;
  context?: FlowStudioContextConfig;
  command?: FlowStudioCommandConfig;
  memoryWrite?: FlowStudioMemoryWriteConfig;
  playbook?: FlowStudioPlaybookConfig;
  dynamicParallel?: FlowStudioDynamicParallelConfig;
  tournament?: FlowStudioTournamentConfig;
  http?: FlowStudioHttpConfig;
  rss?: FlowStudioRssConfig;
  store?: FlowStudioStoreConfig;
  chart?: FlowStudioChartConfig;
  notify?: FlowStudioNotifyConfig;
  dialog?: FlowStudioDialogConfig;
  mcp?: FlowStudioMcpConfig;
  panel?: FlowStudioPanelConfig;
  documents?: FlowStudioDocumentsConfig;
  extract?: FlowStudioExtractConfig;
  generateDocument?: FlowStudioGenerateDocumentConfig;
  knowledge?: FlowStudioKnowledgeConfig;
  database?: FlowStudioDatabaseConfig;
  /** Agent: what the model may call natively on Flow's providers (ADR-0017). */
  agentTools?: FlowStudioAgentTool[];
  /** Agent: default FLOW_AGENT_MAX_TOOL_CALLS, 1 to 100. */
  maxToolCalls?: number;
  /** Router rules; compiled to `condition`, which stays the expression the engine evaluates. */
  rules?: FlowStudioRuleSet;
  /** Entry (`input`) node: JSON Schema of what a run needs. */
  input?: { schema?: Record<string, unknown> };
  permissions?: FlowStudioPermissionSpec;
  budget?: FlowStudioBudgetSpec;
  metadata?: Record<string, unknown>;
  position?: { x: number; y: number };
}

export interface FlowStudioEdge {
  id?: string;
  from: string;
  to: string;
  guard?: string;
  outcome?: FlowStudioDirection;
  priority?: number;
  label?: string;
  metadata?: Record<string, unknown>;
}

export interface FlowStudioGraph {
  format: typeof FLOW_GRAPH_FORMAT;
  id: string;
  name: string;
  description?: string;
  start: string;
  nodes: FlowStudioNode[];
  edges: FlowStudioEdge[];
  modelProfiles?: FlowStudioModelProfile[];
  runners?: FlowStudioRunnerDefinition[];
  subgraphs?: Record<string, FlowStudioGraph>;
  state?: FlowStudioStateSpec;
  permissions?: FlowStudioPermissionSpec;
  budget?: FlowStudioBudgetSpec;
  triggers?: FlowStudioTrigger[];
  onFailure?: FlowStudioOnFailure;
  tags?: string[];
  metadata?: Record<string, unknown>;
}

export interface FlowStudioValidationIssue {
  kind: 'error' | 'warning';
  code: string;
  message: string;
  path: string;
  hint?: string;
}

export interface FlowStudioValidationResult {
  valid: boolean;
  errors: FlowStudioValidationIssue[];
  warnings: FlowStudioValidationIssue[];
}

export type FlowStudioEffectKind = 'none' | 'read' | 'write' | 'command' | 'network' | 'message' | 'deploy' | 'custom';

export interface FlowStudioArtifact {
  id: string;
  nodeId: string;
  kind: 'text' | 'json' | 'log' | 'tool-output' | 'report' | 'file' | 'diff' | 'evidence';
  name: string;
  payload: unknown;
  mimeType?: string;
  uri?: string;
  digest?: string;
  createdAt?: string;
}

export interface FlowStudioContext { [key: string]: unknown }

export interface FlowStudioUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
}

export interface FlowStudioMemoryCandidate {
  id: string;
  status: 'candidate' | 'approved' | 'rejected' | 'written' | 'failed';
  revision: string | number;
  scope?: FlowStudioMemoryScope;
  kind?: 'fact' | 'decision' | 'preference' | 'instruction' | 'summary';
  key?: string;
  value: unknown;
  tags?: string[];
  approvedAt?: string;
  approvedBy?: string;
}

export interface FlowStudioMemoryWriteRecord {
  candidateId: string;
  revision: string | number;
  scope: FlowStudioMemoryScope;
  scopeId?: string;
  storeId?: string;
  status: 'written' | 'failed';
  digest?: string;
  writtenAt?: string;
  error?: string;
}

/** Host-trusted approval for one immutable memory candidate revision. */
export interface FlowStudioMemoryApproval {
  id: string;
  revision: string | number;
  scope: FlowStudioMemoryScope;
  /** Optional logical scope identifier of the exact Memory Write destination. */
  scopeId?: string;
  /** Optional backing store identifier of the exact Memory Write destination. */
  storeId?: string;
  /** Graph containing the Memory Write node this receipt authorizes. */
  graphId: string;
  /** Exact Memory Write node this receipt authorizes. */
  nodeId: string;
  candidateDigest: string;
  approvedAt?: string;
  approvedBy?: string;
  evidence?: FlowStudioArtifact[];
}

/** Internal run-wide step counter shared by nested subgraphs. */
export interface FlowStudioStepLedger {
  count: number;
  maxSteps: number;
}

export interface FlowStudioContextPack {
  summary?: string;
  memories?: unknown[];
  files?: Array<{ path: string; content?: string; digest?: string; truncated?: boolean }>;
  symbols?: unknown[];
  signals?: Record<string, unknown>;
  sections?: Array<{ title: string; content: unknown; provenance?: string }>;
  provenance?: Array<{ kind: string; ref: string; digest?: string }>;
  truncated?: boolean;
}

export interface FlowStudioEffectRecord {
  id: string;
  idempotencyKey: string;
  runId: string;
  nodeId: string;
  toolId?: string;
  kind: FlowStudioEffectKind;
  status: 'started' | 'completed' | 'failed' | 'uncertain' | 'skipped';
  startedAt: string;
  finishedAt?: string;
  inputDigest?: string;
  output?: Record<string, unknown>;
  error?: string;
}

export interface FlowStudioCheckpoint {
  id: string;
  runId: string;
  graphId: string;
  graphFormat: string;
  graphDigest: string;
  nodeId: string;
  nextNodeId?: string;
  reason: 'node-complete' | 'gate' | 'wait' | 'dialog' | 'failure' | 'manual';
  context: FlowStudioContext;
  visited: string[];
  effects: FlowStudioEffectRecord[];
  artifacts?: FlowStudioArtifact[];
  usage: FlowStudioUsage;
  createdAt: string;
  wait?: FlowStudioWaitConfig;
  metadata?: Record<string, unknown>;
}

export interface FlowStudioRunEvent {
  kind:
    | 'run.started'
    | 'run.resumed'
    | 'run.cancelled'
    | 'node.enter'
    | 'node.output'
    | 'node.success'
    | 'node.failed'
    | 'node.retry'
    | 'node.handled'
    | 'node.requeued'
    | 'node.skipped'
    | 'branch.started'
    | 'branch.completed'
    | 'branch.waiting'
    | 'parallel.item.started'
    | 'parallel.item.completed'
    | 'parallel.item.failed'
    | 'tournament.comparison.started'
    | 'tournament.comparison.completed'
    | 'loop.iteration'
    | 'gate.required'
    | 'gate.resolved'
    | 'wait.started'
    | 'wait.resolved'
    | 'dialog.opened'
    | 'dialog.answered'
    | 'dialog.timeout'
    | 'effect.started'
    | 'effect.completed'
    | 'effect.skipped'
    | 'checkpoint.created'
    | 'budget.updated'
    | 'run.completed'
    | 'run.failed'
    | 'run.onFailure'
    | 'tool.called'
    | 'tool.completed'
    | 'tool.refused'
    | 'screen.generated'
    | 'panel.shown';
  runId: string;
  nodeId?: string;
  edgeId?: string;
  message: string;
  detail?: Record<string, unknown>;
  step: number;
  at: string;
}

export interface FlowStudioGatePolicy {
  defaultAction?: FlowStudioGateDecision;
  defaultToNodeId?: string;
  byNode?: Record<string, { action?: FlowStudioGateDecision; toNodeId?: string; decisionId?: string }>;
}

export interface FlowStudioGateRequest {
  runId: string;
  nodeId: string;
  label: string;
  kind: FlowStudioGateKind;
  decisions: FlowStudioToolDecision[];
  context: FlowStudioContext;
  payload?: unknown;
}

export interface FlowStudioGateResult {
  decisionId?: string;
  toNodeId?: string;
  message?: string;
  action?: FlowStudioGateDecision;
  evidence?: FlowStudioArtifact[];
  score?: number;
  blockers?: string[];
  warnings?: string[];
  /** Explicit candidate revisions approved by the human decision. */
  memoryApprovals?: FlowStudioMemoryApproval[];
}

export interface FlowStudioInteractionEnvelope {
  type: 'gate' | 'permission' | 'wait' | 'dialog';
  graphId: string;
  nodeId: string;
  kind?: FlowStudioGateKind | FlowStudioWaitKind;
  label?: string;
  decisions?: FlowStudioToolDecision[];
  requireEvidence?: boolean;
  pendingHumanPath?: string;
  permission?: string;
  toolId?: string;
  eventName?: string;
  correlationKey?: string;
  dueAt?: string;
  durationMs?: number;
  until?: string;
  timeoutMs?: number;
  onTimeout?: 'continue' | 'fail';
  memoryWriteTargets?: Array<{
    nodeId: string;
    label: string;
    scope: FlowStudioMemoryScope;
    scopeId?: string;
    storeId?: string;
  }>;
}

export interface FlowStudioDialogAnswer {
  action: string;
  data: Record<string, unknown>;
  channel: 'app' | 'studio' | 'telegram' | 'cli' | 'timeout';
  by: string;
  at: string;
  /**
   * Data-model key of each choice field → the values the person typed instead of picking a listed option. Derived by
   * the server when it records the answer; a value sent by a client is ignored.
   */
  typed?: Record<string, string[]>;
}

export interface FlowStudioResumeRequest {
  checkpoint: FlowStudioCheckpoint;
  signal?: Record<string, unknown>;
  gate?: FlowStudioGateResult;
  /** Answer to the open dialog of a 'dialog' checkpoint. */
  answer?: FlowStudioDialogAnswer;
  forkRun?: boolean;
}

export interface FlowStudioRunRequest {
  graph: FlowStudioGraph;
  runId?: string;
  input?: FlowStudioContext;
  maxSteps?: number;
  gatePolicy?: FlowStudioGatePolicy;
  onEvent?: (event: FlowStudioRunEvent) => void;
  onCheckpoint?: (checkpoint: FlowStudioCheckpoint) => void | Promise<void>;
  /** Write-ahead effect receipt hook. Resolves before an external effect starts and after it settles. */
  onEffect?: (effect: FlowStudioEffectRecord) => void | Promise<void>;
  onGate?: (request: FlowStudioGateRequest) => Promise<FlowStudioGateResult>;
  runnerAdapters?: Record<string, FlowStudioRunnerAdapter>;
  providerAdapters?: Record<string, FlowStudioProviderAdapter>;
  toolAdapters?: Record<string, FlowStudioToolAdapter>;
  memoryAdapter?: FlowStudioMemoryAdapter;
  playbookAdapters?: Record<string, FlowStudioPlaybookAdapter>;
  defaultProvider?: FlowStudioProviderBinding;
  defaultModelProfileId?: string;
  modelProfiles?: Record<string, FlowStudioModelProfile>;
  /** Trusted workspace base used to resolve relative RAG paths. */
  workspaceRoot?: string;
  resolveSubgraph?: (ref: string, graph: FlowStudioGraph) => Promise<FlowStudioGraph>;
  resume?: FlowStudioResumeRequest;
  effects?: FlowStudioEffectRecord[];
  /** Trusted approvals supplied by the host UI or produced by a human Gate. */
  memoryApprovals?: FlowStudioMemoryApproval[];
  signal?: AbortSignal;
  /** Current nesting depth used to bound recursive subgraphs. */
  subgraphDepth?: number;
  /** Maximum nested subgraphs for this execution. Defaults to 12. */
  maxSubgraphDepth?: number;
  /** Explicit preview mode. Production execution never falls back to simulated adapters. */
  simulationMode?: boolean;
  /** Internal run-wide limiter shared with nested subgraphs; callers normally omit it. */
  concurrencyLimiter?: FlowStudioConcurrencyLimiter;
  /** Internal run-wide step ledger shared with nested subgraphs; callers normally omit it. */
  stepLedger?: FlowStudioStepLedger;
  /** Host IO used by registered blocks (HTTP, RSS, data, charts, notifications, MCP, dialogs). */
  services?: FlowStudioBlockServices;
}

export interface FlowStudioPlaybookDefinition {
  id: string;
  name?: string;
  description?: string;
}

export interface FlowStudioConcurrencyLimiter {
  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

export interface FlowStudioRunResult {
  runId: string;
  parentRunId?: string;
  graphId: string;
  status: FlowStudioRunStatus;
  statusMessage?: string;
  startedAt: string;
  finishedAt?: string;
  visited: string[];
  artifacts: FlowStudioArtifact[];
  finalContext: FlowStudioContext;
  events: FlowStudioRunEvent[];
  checkpoints: FlowStudioCheckpoint[];
  effects: FlowStudioEffectRecord[];
  usage: FlowStudioUsage;
  waiting?: { nodeId: string; kind: 'gate' | 'wait' | 'dialog'; checkpointId: string; detail?: Record<string, unknown> };
  error?: string;
}

export interface FlowStudioRunnerOutput {
  summary?: string;
  output?: Record<string, unknown>;
  artifacts?: FlowStudioArtifact[];
  usage?: Partial<FlowStudioUsage>;
  sessionId?: string;
  /** Tool calls requested by an agent runner; every id must exist in node.tools. */
  toolCalls?: Array<{ toolId: string; args?: string[]; idempotencyKey?: string }>;
  /** Native tool calls the model asked for (ADR-0017); the engine runs them and calls the adapter again. */
  toolUses?: FlowStudioToolUse[];
  /** The model's text of a turn that asked for tools. */
  text?: string;
  /** The adapter's own state of that turn (thought signatures, item ids), sent back with it. */
  turnState?: Record<string, unknown>;
}

export type FlowStudioRunnerAdapter = (args: {
  node: FlowStudioNode;
  graph: FlowStudioGraph;
  runId: string;
  context: FlowStudioContext;
  input: FlowStudioContext;
  prompt: string;
  runner: FlowStudioRunnerBinding;
  model?: FlowStudioModelProfile;
  signal?: AbortSignal;
  onEvent?: (event: FlowStudioRunEvent) => void;
  /** Tools the model may call natively; only Flow's providers take them. */
  tools?: FlowStudioToolSpec[];
  /** Earlier turns of this step that asked for tools, with their results. */
  turns?: FlowStudioToolTurn[];
}) => Promise<FlowStudioRunnerOutput>;

export type FlowStudioProviderAdapter = FlowStudioRunnerAdapter;

export type FlowStudioToolAdapter = (args: {
  nodeId: string;
  runId: string;
  context: FlowStudioContext;
  tool: FlowStudioToolBinding;
  node: FlowStudioNode;
  signal?: AbortSignal;
  onEvent?: (event: FlowStudioRunEvent) => void;
}) => Promise<FlowStudioRunnerOutput>;

export interface FlowStudioMemoryAdapter {
  loadContext(args: {
    node: FlowStudioNode;
    runId: string;
    graph: FlowStudioGraph;
    context: FlowStudioContext;
    config: FlowStudioContextConfig;
    workspaceRoot?: string;
    signal?: AbortSignal;
  }): Promise<{ pack: FlowStudioContextPack; artifacts?: FlowStudioArtifact[] }>;
  writeCandidate(args: {
    node: FlowStudioNode;
    runId: string;
    graph: FlowStudioGraph;
    context: FlowStudioContext;
    config: FlowStudioMemoryWriteConfig;
    candidate: FlowStudioMemoryCandidate;
    approval: FlowStudioMemoryApproval;
    workspaceRoot?: string;
    signal?: AbortSignal;
  }): Promise<FlowStudioMemoryWriteRecord>;
}

export interface FlowStudioPlaybookRunResult {
  ok: boolean;
  stop?: boolean;
  message?: string;
  value?: unknown;
  output?: Record<string, unknown>;
  artifacts?: FlowStudioArtifact[];
  signals?: Record<string, unknown>;
  issues?: string[];
  diagnostics?: unknown[];
  usage?: Partial<FlowStudioUsage>;
}

export type FlowStudioPlaybookAdapter = (args: {
  node: FlowStudioNode;
  runId: string;
  graph: FlowStudioGraph;
  context: FlowStudioContext;
  config: FlowStudioPlaybookConfig;
  workspaceRoot?: string;
  signal?: AbortSignal;
  onEvent?: (event: FlowStudioRunEvent) => void;
}) => Promise<FlowStudioPlaybookRunResult>;

export interface FlowStudioAuthorRequest {
  instruction: string;
  currentGraph?: FlowStudioGraph;
  availableRunners?: FlowStudioRunnerDefinition[];
  availableModels?: FlowStudioModelProfile[];
  availableTools?: FlowStudioToolBinding[];
  availablePlaybooks?: FlowStudioPlaybookDefinition[];
  constraints?: string[];
}

export interface FlowStudioAuthorResult {
  graph: FlowStudioGraph;
  summary?: string;
  assumptions?: string[];
  validation: FlowStudioValidationResult;
  raw?: unknown;
}

export type FlowStudioAuthorAdapter = (args: {
  request: FlowStudioAuthorRequest;
  systemPrompt: string;
  schema: Record<string, unknown>;
  signal?: AbortSignal;
}) => Promise<unknown>;

/** Writes one validation issue; `path` is relative to the node (for example "http/url"). */
export type FlowStudioBlockIssueWriter = (kind: 'error' | 'warning', code: string, message: string, path: string) => void;

/** One registered node type outside the engine core (ADR-0009). Handlers never do IO themselves. */
export interface FlowStudioBlockHandler {
  type: FlowStudioBlockNodeType;
  configKey: FlowStudioBlockConfigKey;
  /** JSON Schema fragment merged into FLOW_STUDIO_GRAPH_SCHEMA; self-contained (no $ref). */
  configSchema: Record<string, unknown>;
  effect: FlowStudioEffectKind;
  /** The effect of one configured node when it depends on its config (default: `effect`). */
  effectOf?(node: FlowStudioNode): FlowStudioEffectKind;
  authoring: { summary: string; example: Record<string, unknown> };
  validate(node: FlowStudioNode, issue: FlowStudioBlockIssueWriter, graph: FlowStudioGraph): void;
  execute(node: FlowStudioNode, context: FlowStudioContext, runtime: FlowStudioBlockRuntime): Promise<FlowStudioBlockOutcome>;
  /** The block's tool form, when an agent step may call it natively (ADR-0017). */
  tool?: FlowStudioBlockToolForm;
  /** Continues a block that paused with a dialog of source `block`; `saved` is what it kept in the wait. */
  resume?(node: FlowStudioNode, context: FlowStudioContext, answer: FlowStudioDialogAnswer,
          saved: Record<string, unknown>, runtime: FlowStudioBlockRuntime): Promise<FlowStudioBlockOutcome>;
}

/** `nextNodeId` undefined = follow the node's edges. */
export interface FlowStudioBlockOutcome { context: FlowStudioContext; nextNodeId?: string }

export interface FlowStudioBlockRuntime {
  runId: string;
  graph: FlowStudioGraph;
  workspaceRoot?: string;
  simulation: boolean;
  signal: AbortSignal;
  services: FlowStudioBlockServices;
  emit(kind: FlowStudioRunEvent['kind'], message: string, detail?: Record<string, unknown>): void;
  /** Applies the existing permission and approval rules. */
  authorize(permission: string): Promise<void>;
  /** Runs an external effect once per idempotency key, with write-ahead receipts. */
  withEffect<T>(kind: FlowStudioEffectKind, idempotencyKey: string, run: () => Promise<T>): Promise<T>;
  addArtifact(artifact: Omit<FlowStudioArtifact, 'id' | 'nodeId' | 'createdAt'>): FlowStudioArtifact;
  /** Replaces {{state.path}} placeholders. */
  resolveTemplate(text: string, context: FlowStudioContext): string;
  /** Writes a 'dialog' checkpoint and leaves the run waiting. */
  pause(interaction: FlowStudioInteractionEnvelope, detail: Record<string, unknown>): Promise<never>;
  t(key: string, params?: Record<string, unknown>): string;
  /** Asks the node's provider for structured outputs; the engine gives it. */
  askModel?(request: FlowStudioModelRequest): Promise<FlowStudioModelReply>;
}

export interface FlowStudioBlockServices {
  http?: FlowStudioHttpService;
  rss?: FlowStudioRssService;
  data?: FlowStudioDataService;
  chart?: FlowStudioChartService;
  notify?: FlowStudioNotifyService;
  mcp?: FlowStudioMcpService;
  dialog?: FlowStudioDialogService;
  panel?: FlowStudioPanelService;
  screens?: FlowStudioScreensService;
  documents?: FlowStudioDocumentsService;
  knowledge?: FlowStudioKnowledgeService;
  database?: FlowStudioDatabaseService;
}

export interface FlowStudioHttpRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
  /** `secret` is a vault key name; the service resolves it. */
  auth?: { secret: string; scheme: 'bearer' | 'header' | 'basic'; header?: string };
  responseAs: 'json' | 'text' | 'file';
  fileName?: string;
  runId: string;
  /** JSONPath (json) or CSS selector and attribute (text), applied by the service; the result is `extracted`. */
  extract?: { jsonPath?: string; css?: string; attr?: string };
}

export interface FlowStudioHttpResponse {
  status: number;
  headers: Record<string, string>;
  json?: unknown;
  text?: string;
  extracted?: unknown;
  file?: { path: string; digest: string; mimeType?: string };
}

export interface FlowStudioHttpService {
  request(req: FlowStudioHttpRequest, signal: AbortSignal): Promise<FlowStudioHttpResponse>;
}

export interface FlowStudioRssItem { title: string; link: string; published?: string; summary?: string; source: string; author?: string }

export interface FlowStudioRssService {
  read(feeds: string[], options: { maxItems?: number; discover?: boolean }, signal: AbortSignal): Promise<FlowStudioRssItem[]>;
}

export interface FlowStudioDataService {
  insert(collection: string, items: unknown[], key: string): Promise<number>;
  find(collection: string, where?: FlowStudioRuleSet): Promise<unknown[]>;
  filterNew(collection: string, items: unknown[], key: string): Promise<unknown[]>;
  update(collection: string, items: unknown[], key: string): Promise<number>;
  remove(collection: string, where?: FlowStudioRuleSet): Promise<number>;
  prune(collection: string, retentionDays: number): Promise<number>;
  getCursor(name: string): Promise<unknown>;
  setCursor(name: string, value: unknown): Promise<void>;
}

export interface FlowStudioChartFile { format: 'png' | 'svg' | 'html'; path: string; digest: string; mimeType: string }

export interface FlowStudioChartService {
  render(spec: FlowStudioChartConfig, rows: unknown[], runId: string): Promise<FlowStudioChartFile[]>;
}

export interface FlowStudioNotifyMessage {
  channels: FlowStudioNotifyChannel[];
  title: string;
  body: string;
  attachments: string[];
  actions: FlowStudioNotifyAction[];
  email?: { to: string[] };
  runId: string;
  nodeId: string;
  idempotencyKey: string;
}

export interface FlowStudioNotifyService {
  send(message: FlowStudioNotifyMessage): Promise<Array<{ channel: string; ok: boolean; error?: string }>>;
}

export interface FlowStudioMcpService {
  call(server: string, tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  listTools?(server: string, signal?: AbortSignal): Promise<Array<{ name: string; description?: string; inputSchema?: unknown }>>;
}

export interface FlowStudioDialogRequest {
  runId: string;
  nodeId: string;
  graphId: string;
  dialog: FlowStudioDialogConfig;
  resolved: { title: string; message?: string; show: Array<{ kind: string; url?: string; text?: string; title?: string }> };
}

export interface FlowStudioDialogService {
  opened(request: FlowStudioDialogRequest): Promise<void>;
  closed(runId: string, nodeId: string, answer: FlowStudioDialogAnswer): Promise<void>;
}

// ---------- tools (ADR-0017) ----------

/** One tool an agent step may call. */
export interface FlowStudioAgentTool {
  /** A block type with a tool form, `mcp:<server>/<tool>`, `ask_person` or `show_panel`. */
  use: string;
  /** Config fixed by the author; it wins over the model's input. */
  config?: Record<string, unknown>;
}

export interface FlowStudioToolSpec { name: string; description: string; inputSchema: Record<string, unknown> }
export interface FlowStudioToolUse { id: string; name: string; input: Record<string, unknown> }
export interface FlowStudioToolResult { useId: string; content: string; isError?: boolean }

/** One model turn that asked for tools, with their results; `state` is the adapter's own (thought signatures, item ids). */
export interface FlowStudioToolTurn { text?: string; uses: FlowStudioToolUse[]; results: FlowStudioToolResult[]; state?: Record<string, unknown> }

/** Where a step's tool loop stands; saved in the checkpoint when a tool pauses the run. */
export interface FlowStudioAgentLoopState { turns: FlowStudioToolTurn[]; pending?: FlowStudioToolTurn; awaiting?: string; calls: number }

/** How a block runs as a tool of an agent step. */
export interface FlowStudioBlockToolForm {
  /** `^[a-z][a-z0-9_]{0,63}$`, unique among the forms. */
  name: string;
  /** English, for the model. */
  description: string;
  /** JSON Schema of an object. */
  inputSchema: Record<string, unknown>;
  /** Keys the author must fix in the listing's `config` (a connection). */
  requiredConfig?: string[];
  /** The block config of one call: `fixed` over the input; reads `toolInput.*`; outputPath FLOW_TOOL_RESULT_PATH. */
  toConfig(input: Record<string, unknown>, fixed: Record<string, unknown>): Record<string, unknown>;
}

export interface FlowStudioModelRequest { binding?: FlowStudioProviderBinding; prompt: string; outputs: string[] }
export interface FlowStudioModelReply { output: Record<string, unknown>; summary?: string }

// ---------- dialogs that are not Dialog nodes ----------

export type FlowStudioDialogSource =
  | { kind: 'node' }
  | { kind: 'tool'; tool: 'ask_person'; useId: string }
  | { kind: 'block'; type: FlowStudioBlockNodeType };

/** The `detail` of a dialog wait and the metadata of its checkpoint; no `source` means a Dialog node. */
export interface FlowStudioDialogWait {
  /** Resolved; what a dialog of another source is validated against. */
  dialog: FlowStudioDialogConfig;
  show: Array<Record<string, unknown>>;
  openedAt: string;
  dueAt?: string;
  source?: FlowStudioDialogSource;
  /** Source tool. */
  loop?: FlowStudioAgentLoopState;
  /** Source block. */
  saved?: Record<string, unknown>;
}

// ---------- panels and generated screens ----------

export interface FlowStudioPanelConfig {
  /** Panels with the same id replace each other in a run; default: the node id. */
  id?: string;
  /** Placeholders allowed. */
  title: string;
  /** Catalog components, dashboard kind. */
  surface: A2uiSurface;
  /** Data entry name -> state path of a list of objects. */
  data?: Record<string, string>;
  /** Default both. */
  channels?: Array<'studio' | 'app'>;
}

export interface FlowStudioPanelShown {
  panelId: string;
  nodeId: string;
  title: string;
  recipe: Recipe;
  run: RunResult;
  channels: Array<'studio' | 'app'>;
  /** Shown by `show_panel`. */
  generated?: boolean;
  useId?: string;
}

export interface FlowStudioPanelService { shown(runId: string, panel: FlowStudioPanelShown): Promise<void> }

/** `usage` sums every model call the generator made (repairs included), so the engine counts it against the run's limits. */
export interface FlowStudioScreensService {
  generate(request: { kind: 'dialog' | 'dashboard'; description: string; binding?: FlowStudioProviderBinding; runId: string },
           signal: AbortSignal): Promise<({ ok: true; recipe: Recipe } | { ok: false; message: string }) & { usage?: Partial<FlowStudioUsage> }>;
}

// ---------- file blocks ----------

/** Raw roots of one file block: the graph's (or the workspace) and the node's, which narrow them. */
export interface FlowStudioFileRoots { workspaceRoot?: string; graph?: string[]; node?: string[] }

export type FlowStudioDocumentFormat = 'pdf' | 'docx' | 'xlsx' | 'csv' | 'pptx' | 'md' | 'txt' | 'html';

export interface FlowStudioDocumentsConfig {
  operation: 'read' | 'convert';
  /** Placeholders allowed; inside fileRoots. */
  path: string;
  /** Convert. */
  to?: 'pdf' | 'docx' | 'csv' | 'xlsx';
  /** Convert: file to write; default `path` with the new extension. */
  target?: string;
  /** xlsx: read only this sheet; convert to csv: this sheet (default the first). */
  sheet?: string;
  outputPath: string;
}

export interface FlowStudioDocumentContent {
  format: 'pdf' | 'docx' | 'xlsx' | 'csv' | 'md' | 'txt' | 'html';
  /** Workspace-relative, forward slashes. */
  path: string;
  text: string;
  /** pdf. */
  pages?: Array<{ number: number; text: string }>;
  /** docx: table, row, cell. */
  tables?: string[][][];
  /** xlsx. */
  sheets?: Array<{ name: string; columns: string[]; rows: Array<Record<string, unknown>> }>;
  /** csv. */
  columns?: string[];
  rows?: Array<Record<string, unknown>>;
  warnings: string[];
}

export interface FlowStudioWrittenDocument { format: FlowStudioDocumentFormat; path: string; bytes: number }

export interface FlowStudioGenerateDocumentConfig {
  format: 'pdf' | 'docx' | 'xlsx' | 'pptx';
  /** pdf, docx, pptx: Markdown with {{state.path}}; images as ![alt](path). */
  template?: string;
  /** Or a .md file inside fileRoots. */
  templatePath?: string;
  /** xlsx. */
  sheets?: Array<{ name: string; from: string; columns?: Array<{ key: string; label?: string }> }>;
  /** Placeholders allowed; inside fileRoots. */
  target: string;
  /** Receives a FlowStudioWrittenDocument. */
  outputPath: string;
}

export interface FlowStudioDocumentsService {
  read(request: { path: string; sheet?: string; roots: FlowStudioFileRoots }, signal: AbortSignal): Promise<FlowStudioDocumentContent>;
  convert(request: { path: string; to: 'pdf' | 'docx' | 'csv' | 'xlsx'; target?: string; sheet?: string; roots: FlowStudioFileRoots },
          signal: AbortSignal): Promise<FlowStudioWrittenDocument>;
  generate?(request: { format: 'pdf' | 'docx' | 'xlsx' | 'pptx'; markdown?: string;
                       sheets?: Array<{ name: string; columns: Array<{ key: string; label: string }>; rows: Array<Record<string, unknown>> }>;
                       target: string; roots: FlowStudioFileRoots }, signal: AbortSignal): Promise<FlowStudioWrittenDocument>;
}

export interface FlowStudioExtractConfig {
  /** JSON Schema of an object; its properties are the fields. */
  schema: Record<string, unknown>;
  /** State path: a text, or a FlowStudioDocumentContent (its `text`). */
  from: string;
  /** Default 0.8. */
  threshold?: number;
  /** As an agent step. */
  provider?: FlowStudioProviderBinding;
  instructions?: string;
  /** Default true; false never opens the review dialog (tool calls). */
  review?: boolean;
  /** Review dialog; default ['studio', 'app']. */
  channels?: FlowStudioDialogChannel[];
  outputPath: string;
}

export interface FlowStudioExtractResult { fields: Record<string, unknown>; confidence: Record<string, number>; reviewed: string[]; corrected: string[] }

export interface FlowStudioKnowledgeConfig {
  operation: 'index' | 'ask';
  /** `^[a-z0-9][a-z0-9-]{0,63}$`. */
  index: string;
  /** Index: inside fileRoots. */
  folder?: string;
  /** Index: globs; default every readable format. */
  patterns?: string[];
  /** Ask; placeholders allowed. */
  question?: string;
  /** Ask; default 5, at most 50. */
  limit?: number;
  /** Index; absent: search by words only. */
  embeddings?: { providerId: string; modelId: string };
  outputPath: string;
}

export interface FlowStudioKnowledgePassage { file: string; page?: number; position: number; text: string; score: number }

export interface FlowStudioKnowledgeAnswer {
  index: string;
  question: string;
  mode: 'words' | 'words+meaning';
  passages: FlowStudioKnowledgePassage[];
  refreshed: { added: number; changed: number; removed: number };
}

export interface FlowStudioKnowledgeIndexResult {
  index: string; folder: string; files: number; passages: number;
  added: number; changed: number; removed: number; embeddings: boolean;
  /** Files that could not be read, and embeddings the provider cannot give (the index then searches by words only). */
  warnings?: string[];
}

export interface FlowStudioKnowledgeService {
  index(request: { index: string; folder: string; patterns: string[]; embeddings?: { providerId: string; modelId: string };
                   roots: FlowStudioFileRoots }, signal: AbortSignal): Promise<FlowStudioKnowledgeIndexResult>;
  ask(request: { index: string; question: string; limit: number; roots: FlowStudioFileRoots }, signal: AbortSignal): Promise<FlowStudioKnowledgeAnswer>;
}

export interface FlowStudioDatabaseConnection {
  file?: string; host?: string; port?: number; database?: string;
  /** `passwordSecret` is a vault name. */
  user?: string; passwordSecret?: string; ssl?: boolean;
}

export interface FlowStudioDatabaseConfig {
  engine: 'sqlite' | 'postgres' | 'sqlserver' | 'mysql';
  /** sqlite: file inside fileRoots; others: host, port, database, user, passwordSecret (vault name). */
  connection: FlowStudioDatabaseConnection;
  /** One statement; named parameters `:name`. */
  statement: string;
  /** Parameter name -> state path. */
  params?: Record<string, string>;
  /** Default 1000. */
  rowLimit?: number;
  /** Default false. */
  changesData?: boolean;
  outputPath: string;
}

export interface FlowStudioDatabaseResult { columns: string[]; rows: Array<Record<string, unknown>>; rowCount: number; changed: number; truncated: boolean }

export interface FlowStudioDatabaseService {
  query(request: { engine: FlowStudioDatabaseConfig['engine']; connection: FlowStudioDatabaseConnection; statement: string;
                   params: Record<string, unknown>; rowLimit: number; changesData: boolean; roots: FlowStudioFileRoots },
        signal: AbortSignal): Promise<FlowStudioDatabaseResult>;
}
