import { existsSync, promises as fs, statSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createFlowStudioTemplate, t, type FlowStudioGraph } from 'flow-studio-shared';
import type { FlowFeatureContext } from '../types';
import { inspectTemplate, templateListing, type FlowTemplateInspection } from './inspection';
import {
    deleteTemplate, isTemplateId, listTemplates, markInspected, needsInspection, readTemplate, saveTemplate, templateError,
    templateGraph, templateLibraryRoot, writeTemplateFiles, type FlowTemplate
} from './library';
import { TEMPLATE_PACKAGE_SUFFIX, fetchTemplateLink, parseTemplatePackage, readTemplatePackage, writeTemplatePackage } from './package';
import { isFlowTemplateId } from './shipped';

const TEMPLATE_VALUES = ['name', 'description', 'icon', 'tags', 'files', 'presets', 'connectors', 'workspace', 'out'] as const;
const TEMPLATE_FLAGS = ['json', 'inspected'] as const;

interface TemplateArguments {
    positionals: string[];
    values: Record<string, string | boolean | undefined>;
}

/**
 * The words and options after `command` on the command line (`node:util` `parseArgs`, as `flow pack` does). When the
 * command was called in-process, the remaining words and the options the CLI already parsed are used instead.
 */
function commandArguments(command: string, remaining: string[], ctx: FlowFeatureContext): TemplateArguments {
    const index = process.argv.findIndex((arg, position) => position >= 2 && arg.toLowerCase() === command);
    if (index < 0) return { positionals: remaining, values: { json: ctx.options.json, name: ctx.options.name, out: ctx.options.out } };
    const options: Record<string, { type: 'boolean' | 'string' }> = {};
    for (const name of TEMPLATE_FLAGS) options[name] = { type: 'boolean' };
    for (const name of TEMPLATE_VALUES) options[name] = { type: 'string' };
    const parsed = parseArgs({ args: process.argv.slice(index + 1), options, strict: false, allowPositionals: true });
    return { positionals: parsed.positionals, values: parsed.values as TemplateArguments['values'] };
}

const print = (line: string): void => { process.stdout.write(`${line}\n`); };
const printJson = (value: unknown): void => { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); };

function required(value: string | undefined, usage: string): string {
    if (!value) throw templateError('commandUsage', { usage });
    return value;
}

/** Writes `graph` to `file` (relative to the workspace); never overwrites an existing file. */
async function writeNewGraph(graph: FlowStudioGraph, file: string, ctx: FlowFeatureContext): Promise<string> {
    const target = path.resolve(ctx.workspaceRoot, file);
    if (existsSync(target)) throw new Error(t('templates.exists', { file: target }));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, `${JSON.stringify(graph, null, 2)}\n`, 'utf-8');
    return target;
}

function printInspection(inspection: FlowTemplateInspection): void {
    const none = t('templates.inspection.none');
    const section = (label: string, items: string[]): void => {
        print(`  ${t(`templates.inspection.${label}`)}:`);
        for (const item of items.length ? items : [none]) print(`    ${item}`);
    };
    section('commands', inspection.commands);
    section('hosts', inspection.hosts);
    section('connectors', inspection.connectors.map(connector => `${connector.id}: ${connector.command}`));
    section('secrets', inspection.secrets);
    section('files', inspection.files);
    section('schedule', inspection.schedule);
}

/** `flow template save <graph> --name <name> [...]`. */
async function saveCommand(args: TemplateArguments, ctx: FlowFeatureContext): Promise<void> {
    const graphArg = required(args.positionals[1], t('templates.usage'));
    const graphPath = path.resolve(ctx.workspaceRoot, graphArg);
    if (!existsSync(graphPath)) throw templateError('fileMissing', { file: graphPath });
    const graph = JSON.parse(await fs.readFile(graphPath, 'utf8')) as unknown;
    const { values } = args;
    const template = await saveTemplate({
        workspaceRoot: ctx.workspaceRoot, graph, graphPath, name: values.name, description: values.description, icon: values.icon,
        tags: values.tags, files: values.files, presets: values.presets, connectors: values.connectors
    });
    if (values.json) return printJson(templateListing(template));
    print(t('templates.saved', { name: template.manifest.name, id: template.id, folder: path.join(templateLibraryRoot(), template.id) }));
}

/** `flow template export <id> [file]`: never overwrites an existing file. */
async function exportCommand(args: TemplateArguments, ctx: FlowFeatureContext): Promise<void> {
    const id = required(args.positionals[1], t('templates.usage'));
    const bytes = await writeTemplatePackage(id);
    const target = path.resolve(ctx.workspaceRoot, args.positionals[2] || `${id}${TEMPLATE_PACKAGE_SUFFIX}`);
    if (existsSync(target)) throw new Error(t('templates.exists', { file: target }));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes);
    if (args.values.json) return printJson({ ok: true, id, file: target, bytes: bytes.length });
    print(t('templates.exported', { id, file: target }));
}

const isLink = (value: string): boolean => /^[a-z][a-z0-9+.-]*:\/\//i.test(value);

/** `flow template import <file|https link>`: adds the template to the library and prints its inspection. */
async function importCommand(args: TemplateArguments, ctx: FlowFeatureContext): Promise<void> {
    const source = required(args.positionals[1], t('templates.usage'));
    let template: FlowTemplate;
    if (isLink(source)) {
        template = await readTemplatePackage(await fetchTemplateLink(source), source);
    } else {
        const file = path.resolve(ctx.workspaceRoot, source);
        if (!existsSync(file)) throw templateError('fileMissing', { file });
        template = await readTemplatePackage(await fs.readFile(file), path.basename(file));
    }
    const inspection = inspectTemplate(template);
    if (args.values.json) return printJson({ ok: true, template: templateListing(template), inspection });
    print(t('templates.imported', { name: template.manifest.name, id: template.id }));
    printInspection(inspection);
}

/** `flow template inspect <id|file>`: a package file is read and checked, never added to the library. */
async function inspectCommand(args: TemplateArguments, ctx: FlowFeatureContext): Promise<void> {
    const subject = required(args.positionals[1], t('templates.usage'));
    const file = path.resolve(ctx.workspaceRoot, subject);
    const isPackage = existsSync(file) && statSync(file).isFile();
    if (!isPackage && !isTemplateId(subject)) throw templateError('fileMissing', { file });
    const template = isPackage ? parseTemplatePackage(await fs.readFile(file)) : await readTemplate(subject);
    const inspection = inspectTemplate(template);
    if (args.values.json) return printJson({ ok: true, template: templateListing(template), inspection });
    print(`${template.id}  ${template.manifest.name}`);
    printInspection(inspection);
}

async function deleteCommand(args: TemplateArguments): Promise<void> {
    const id = required(args.positionals[1], t('templates.usage'));
    await deleteTemplate(id);
    if (args.values.json) return printJson({ ok: true, id });
    print(t('templates.deleted', { id }));
}

/**
 * `flow template <id> [file] [--inspected]`: creates a graph from a shipped or personal template and writes the
 * template's files into the workspace, keeping every file that already exists. An imported template never inspected
 * is refused without `--inspected`.
 */
async function createFromTemplate(id: string, args: TemplateArguments, ctx: FlowFeatureContext): Promise<void> {
    let template = await readTemplate(id);
    if (needsInspection(template)) {
        if (args.values.inspected !== true) throw templateError('inspectionRequired', { id }, 409);
        template = await markInspected(id);
    }
    const graph = templateGraph(template);
    const target = await writeNewGraph(graph, args.positionals[1] || (typeof args.values.out === 'string' ? args.values.out : '') || `${id}.graph.json`, ctx);
    const { written, conflicts } = await writeTemplateFiles(template, ctx.workspaceRoot);
    if (args.values.json) return printJson({ ok: true, id, file: target, written, conflicts });
    print(t('templates.created', { name: template.manifest.name, id, file: target }));
    if (written.length) print(t('templates.filesWritten', { files: written.join(', ') }));
    for (const file of conflicts) print(t('templates.fileKept', { file }));
}

/**
 * `flow template` with a subcommand (`save`, `export`, `import`, `inspect`, `delete`), a template id, or any other
 * name, which builds the sample flow, its texts in the process language, written to `file` or printed as JSON.
 */
export async function templateCommand(remaining: string[], ctx: FlowFeatureContext): Promise<void> {
    const args = commandArguments('template', remaining, ctx);
    const [first, file] = args.positionals;
    if (first === 'save') return saveCommand(args, ctx);
    if (first === 'export') return exportCommand(args, ctx);
    if (first === 'import') return importCommand(args, ctx);
    if (first === 'inspect') return inspectCommand(args, ctx);
    if (first === 'delete') return deleteCommand(args);
    if (first && (isFlowTemplateId(first) || (isTemplateId(first) && existsSync(path.join(templateLibraryRoot(), first))))) return createFromTemplate(first, args, ctx);
    const graph = createFlowStudioTemplate(first || undefined);
    const output = file || (typeof args.values.out === 'string' ? args.values.out : undefined);
    if (!output) return printJson(graph);
    const target = await writeNewGraph(graph, output, ctx);
    print(t('templates.sampleSaved', { name: graph.name, file: target }));
}

/** `flow templates [--json]`: the shipped templates and the library (`--json` for the listings without graphs). */
export async function listCommand(remaining: string[], ctx: FlowFeatureContext): Promise<void> {
    const args = commandArguments('templates', remaining, ctx);
    const templates = (await listTemplates()).map(templateListing);
    if (args.values.json || ctx.options.json) return printJson(templates.map(({ graph: _graph, ...listing }) => listing));
    if (!templates.length) print(t('templates.listEmpty'));
    for (const template of templates) {
        const origin = t(`templates.origin.${template.origin}`);
        const pending = template.inspected ? '' : ` ${t('templates.notInspected')}`;
        print(`${template.id}  ${template.name}  [${origin}]${pending}\n    ${template.description}`);
    }
}
