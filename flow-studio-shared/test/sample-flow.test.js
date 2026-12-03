'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
    authorFlowStudioGraph,
    createFlowStudioAuthorPrompt,
    createFlowStudioDefaultModelProfiles,
    createFlowStudioTemplate,
    createSimulatedAuthorAdapter,
    validateFlowStudioGraph,
    withLocale
} = require('../lib');

/** The Portuguese texts of the 1.75.0 sample flow and profiles; the pt-BR catalog must keep them word for word. */
const PT_BR_1_75 = {
    name: 'Novo fluxo',
    description: 'Fluxo multiagente com roteamento, paralelo, gate, loop seguro e revisão reutilizável.',
    state: { flow: 'Estado principal', branches: 'Resultados paralelos', review: 'Revisão independente' },
    review: {
        name: 'Revisão independente',
        nodes: {
            revisor: { label: 'Revisar evidências', prompt: 'Revise o resultado em {{resultado}}. Retorne approved, blockers e summary.' },
            'fim-revisao': { label: 'Fim da revisão' }
        }
    },
    nodes: {
        entrada: { label: 'Pedido' },
        planejador: { label: 'Planejar', prompt: 'Crie um plano verificável para: {{flow.request}}' },
        'rotear-risco': { label: 'Risco aceitável?' },
        'gate-risco': { label: 'Aprovar risco', gatePrompt: 'O plano de risco alto pode prosseguir?', decisions: ['Aprovar', 'Aguardar', 'Rejeitar'] },
        'executar-paralelo': { label: 'Executar em paralelo' },
        executor: { label: 'Executar', prompt: 'Execute o plano {{flow.plan}} e devolva resultado e evidências.' },
        pesquisador: { label: 'Pesquisar', prompt: 'Pesquise riscos e alternativas para {{flow.plan}}.' },
        consolidar: { label: 'Consolidar' },
        revisar: { label: 'Revisão independente' },
        corrigir: { label: 'Corrigir blockers' },
        correcao: { label: 'Aplicar correções', prompt: 'Corrija os blockers: {{review.blockers}}' },
        relatorio: { label: 'Relatório final', prompt: 'Produza um relatório curto com resultado, evidências e revisão.' },
        final: { label: 'Concluído' }
    },
    edges: { 'risco-ok': 'sim', 'risco-gate': 'revisar' },
    profiles: {
        'opencode/gpt-5.5': 'Perfil de coordenação e raciocínio profundo.',
        'codex/gpt-5.5-codex': 'Perfil para execução de engenharia via Codex CLI.',
        'opencode-go/minimax-m3': 'Perfil rápido e econômico para execução principal.',
        'opencode-go/deepseek-v4-flash': 'Perfil barato para triagem, transformação e classificação.'
    }
};

/** Every user-facing text of the sample flow, in the shape of `PT_BR_1_75`. */
function textsOf(graph) {
    const nodeTexts = node => ({
        label: node.label,
        ...(node.prompt !== undefined ? { prompt: node.prompt } : {}),
        ...(node.gate?.prompt !== undefined ? { gatePrompt: node.gate.prompt } : {}),
        ...(node.gateDecisions ? { decisions: node.gateDecisions.map(decision => decision.label) } : {})
    });
    return {
        name: graph.name,
        description: graph.description,
        state: Object.fromEntries(Object.entries(graph.state.namespaces).map(([key, value]) => [key, value.description])),
        review: { name: graph.subgraphs.review.name, nodes: Object.fromEntries(graph.subgraphs.review.nodes.map(node => [node.id, nodeTexts(node)])) },
        nodes: Object.fromEntries(graph.nodes.map(node => [node.id, nodeTexts(node)])),
        edges: Object.fromEntries(graph.edges.filter(edge => edge.label).map(edge => [edge.id, edge.label])),
        profiles: Object.fromEntries(graph.modelProfiles.map(profile => [profile.id, profile.description]))
    };
}

/** The graph without its texts or its time-based id: what must not differ between languages. */
function shapeOf(graph) {
    const strip = value => {
        if (Array.isArray(value)) return value.map(strip);
        if (!value || typeof value !== 'object') return value;
        return Object.fromEntries(Object.entries(value)
            .filter(([key]) => !['label', 'prompt', 'description', 'name'].includes(key))
            .map(([key, item]) => [key, strip(item)]));
    };
    const { id: _id, ...rest } = graph;
    return strip(rest);
}

const PORTUGUESE_WORDS = /\b(Novo|fluxo|Revisão|Perfil|Pedido|Planejar|Concluído|Executar)\b/;

test('inside withLocale(pt-BR) the sample flow and profiles keep the 1.75.0 Portuguese texts', () => {
    const graph = withLocale('pt-BR', () => createFlowStudioTemplate());
    assert.deepEqual(textsOf(graph), PT_BR_1_75);
    assert.equal(validateFlowStudioGraph(graph).valid, true, JSON.stringify(validateFlowStudioGraph(graph).errors));
    const profiles = withLocale('pt-BR', () => createFlowStudioDefaultModelProfiles());
    assert.deepEqual(Object.fromEntries(Object.values(profiles).map(profile => [profile.id, profile.description])), PT_BR_1_75.profiles);
});

test('inside withLocale(en) the sample flow and profiles are English, with the same shape', () => {
    const english = withLocale('en', () => createFlowStudioTemplate());
    const portuguese = withLocale('pt-BR', () => createFlowStudioTemplate());
    assert.equal(english.name, 'New flow');
    assert.equal(validateFlowStudioGraph(english).valid, true, JSON.stringify(validateFlowStudioGraph(english).errors));
    const texts = JSON.stringify(textsOf(english));
    assert.doesNotMatch(texts, PORTUGUESE_WORDS);
    assert.match(english.nodes.find(node => node.id === 'planejador').prompt, /\{\{flow\.request\}\}/);
    assert.match(english.subgraphs.review.nodes[0].prompt, /\{\{resultado\}\}/);
    assert.deepEqual(shapeOf(english), shapeOf(portuguese));
    const profiles = withLocale('en', () => createFlowStudioDefaultModelProfiles());
    for (const profile of Object.values(profiles)) assert.doesNotMatch(profile.description, PORTUGUESE_WORDS);
    assert.equal(withLocale('en', () => createFlowStudioTemplate('My flow')).name, 'My flow');
});

test('the engine source holds no Portuguese sample-flow literal', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'engine.ts'), 'utf-8');
    assert.doesNotMatch(source, /Novo fluxo|Revisão independente/);
});

test('the author prompt is English, names the "flow" format and the language of the texts', () => {
    for (const [language, name] of [['en', 'English'], ['pt-BR', 'Brazilian Portuguese']]) {
        const prompt = withLocale(language, () => createFlowStudioAuthorPrompt({ instruction: 'Monitor news' }));
        assert.ok(prompt.includes('"format": "flow"'), 'names the format marker');
        assert.match(prompt, new RegExp(`user-facing text of the flow .* in ${name}\\.`));
        assert.match(prompt, /^You are the architect of Flow Studio\./);
        assert.doesNotMatch(prompt, /\b(Você|Crie|Pedido do usuário|Catálogo|Restrições|Limites)\b/);
    }
});

test('a simulated authoring validates in English and in pt-BR', async () => {
    for (const language of ['en', 'pt-BR']) {
        const result = await withLocale(language, () => authorFlowStudioGraph({ instruction: 'Read the news feeds and ask me to review them' }, createSimulatedAuthorAdapter()));
        assert.equal(result.validation.valid, true, language);
        assert.equal(validateFlowStudioGraph(result.graph).valid, true, language);
    }
});
