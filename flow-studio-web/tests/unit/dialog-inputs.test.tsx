// @vitest-environment jsdom
// Dialog inputs through DialogView (ADR-0003): jgenui's own ChoicePicker and Slider draw Flow's choice rules inside the
// one [data-jgenui] root; Flow's viewers stay outside it. Answers are read from what the view posts.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Recipe } from '@jgenui/core';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no ResizeObserver; the kit's sized controls only need it to exist.
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const answers: Array<{ runId: string; body: { action: string; data?: Record<string, unknown> } }> = [];
// The server refuses every answer (422 without field errors), so the dialog stays open and can be sent again.
vi.mock('../../src/app/session', () => ({
    api: () => ({
        answer: async (runId: string, body: { action: string; data?: Record<string, unknown> }) => {
            answers.push({ runId, body });
            const { ApiError } = await import('../../src/api/client');
            throw new ApiError(422, 'invalid', { errors: [] });
        },
        url: (url: string) => url
    }),
    readSessionToken: () => ''
}));

const { DialogView } = await import('../../src/dialog');
type DialogData = import('../../src/dialog').DialogData;

const picker = (id: string, extra: Record<string, unknown> = {}) => ({
    id, component: 'ChoicePicker', label: id, variant: 'multipleSelection', value: { '@path': `/${id}` },
    options: [{ label: 'AI', value: 'ai' }, { label: 'Tools', value: 'tools' }, { label: 'News', value: 'news' }],
    ...extra
});

let root: Root | undefined;
let host: HTMLElement | undefined;

beforeEach(() => {
    answers.length = 0;
    document.documentElement.dataset.theme = 'dark';
});

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = undefined;
    host = undefined;
});

/** A dialog as `GET /api/runs/{id}/dialog` serves it, with these components under a root Column. */
function dialogOf(components: Array<Record<string, unknown>>, dataModel: Record<string, unknown>, show: DialogData['show'] = []): DialogData {
    const actions = [{ id: 'send', label: 'Send', style: 'primary' as const }];
    const recipe: Recipe = {
        jgenui: 1, kind: 'dialog', catalog: 'jgenui-base@0.1.0', title: 'Pick',
        surface: { components: [{ id: 'root', component: 'Column', children: components.map(component => String(component.id)) }, ...components] as Recipe['surface']['components'], dataModel },
        actions
    };
    return {
        runId: 'run-1', nodeId: 'ask', graphId: 'g', title: 'Pick', show, actions, recipe, source: { kind: 'node' },
        openedAt: '2026-12-03T10:00:00.000Z'
    };
}

function render(dialog: DialogData) {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<DialogView dialog={dialog} channel="studio" />));
    const view = host;
    const chip = (label: string, index = 0) => [...view.querySelectorAll('[data-slot="choice-chips-item"]')].filter(item => item.textContent === label)[index] as HTMLElement;
    /** Presses the primary action and returns the data the view posted. */
    const send = async (): Promise<Record<string, unknown>> => {
        const button = [...view.querySelectorAll('button')].find(item => item.textContent === 'Send') as HTMLButtonElement;
        expect(button.disabled).toBe(false);
        await act(async () => button.click());
        const posted = answers.at(-1);
        expect(posted?.body.action).toBe('send');
        return posted?.body.data ?? {};
    };
    return { host: view, chip, send };
}

const click = (element: Element | null | undefined) => act(() => (element as HTMLElement).click());

function type(input: HTMLInputElement, text: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
        setter.call(input, text);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

describe('dialog inputs drawn by jgenui through DialogView', () => {
    it('a multiple choice with three options shows select-all, on only while every option is marked', async () => {
        const view = render(dialogOf([picker('tags')], { tags: [] }));
        const selectAll = () => view.host.querySelector('[data-slot="choice-select-all"] button[role="checkbox"]') as HTMLButtonElement;
        expect(selectAll()).toBeTruthy();
        expect(selectAll().getAttribute('aria-checked')).toBe('false');
        click(selectAll());
        expect(selectAll().getAttribute('aria-checked')).toBe('true');
        expect((await view.send()).tags).toEqual(['ai', 'tools', 'news']);
        click(view.chip('Tools'));
        expect(selectAll().getAttribute('aria-checked')).toBe('false');
        click(selectAll());
        click(selectAll());
        expect((await view.send()).tags).toEqual([]);
    });

    it('no select-all for a single choice or fewer than three options', () => {
        const view = render(dialogOf([
            picker('single', { variant: 'mutuallyExclusive' }),
            picker('two', { options: [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }] })
        ], { single: [], two: [] }));
        expect(view.host.querySelector('[data-slot="choice-select-all"]')).toBeNull();
    });

    it('"Other…" reveals a text box whose text is the typed value, on single and multiple choice', async () => {
        const view = render(dialogOf([picker('tags'), picker('channel', { variant: 'mutuallyExclusive' })], { tags: ['ai'], channel: ['news'] }));
        const others = () => [...view.host.querySelectorAll('[data-slot="choice-chips-item"]')].filter(item => item.textContent === 'Other…') as HTMLElement[];
        const box = () => view.host.querySelector('[data-slot="choice-other-input"]') as HTMLInputElement | null;
        expect(others()).toHaveLength(2);
        expect(box()).toBeNull();

        click(others()[0]);
        type(box()!, 'Local events');
        expect(box()!.maxLength).toBe(200);
        expect((await view.send()).tags).toEqual(['ai', 'Local events']);
        click(others()[0]);
        expect((await view.send()).tags).toEqual(['ai']);

        click(others()[1]);
        type(box()!, 'Podcast');
        expect((await view.send()).channel).toEqual(['Podcast']);
        click(view.chip('AI', 1));
        expect(box()).toBeNull();
        expect((await view.send()).channel).toEqual(['ai']);
    });

    it('no "Other…" where acceptTypedValue is false', () => {
        const view = render(dialogOf([picker('tags', { acceptTypedValue: false })], { tags: [] }));
        expect([...view.host.querySelectorAll('[data-slot="choice-chips-item"]')].map(item => item.textContent)).toEqual(['AI', 'Tools', 'News']);
        expect(view.host.querySelector('[data-slot="choice-other-input"]')).toBeNull();
    });

    it('the slider has a number box bound to the same value, clamped to its limits and step', async () => {
        const view = render(dialogOf([{ id: 'priority', component: 'Slider', label: 'Priority', min: 1, max: 5, steps: 4, value: { '@path': '/priority' } }], { priority: 3 }));
        const box = () => view.host.querySelector('[data-slot="slider-number"]') as HTMLInputElement;
        expect(box().value).toBe('3');
        type(box(), '4');
        expect((await view.send()).priority).toBe(4);
        type(box(), '9');
        act(() => box().dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
        expect(box().value).toBe('5');
        expect((await view.send()).priority).toBe(5);
        type(box(), '-2');
        act(() => box().dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
        expect((await view.send()).priority).toBe(1);
    });

    it('draws the viewers outside the [data-jgenui] root and the recipe inside it, in the Studio mode', async () => {
        const view = render(dialogOf([picker('tags')], { tags: [] }, [{ kind: 'text', title: 'Note', text: 'Read this first.' }]));
        const scope = view.host.querySelector('[data-jgenui]') as HTMLElement;
        expect(view.host.querySelectorAll('[data-jgenui]')).toHaveLength(1);
        const viewer = view.host.querySelector('.fs-viewer') as HTMLElement;
        expect(viewer.textContent).toContain('Read this first.');
        expect(scope.contains(viewer)).toBe(false);
        expect(scope.querySelector('[data-slot="dialog-frame"]')).toBeTruthy();
        expect(scope.querySelector('[data-slot="choice-chips"]')).toBeTruthy();
        expect(scope.getAttribute('data-jgenui-mode')).toBe('dark');
        await act(async () => { document.documentElement.dataset.theme = 'light'; await Promise.resolve(); });
        expect(scope.getAttribute('data-jgenui-mode')).toBe('light');
    });
});
