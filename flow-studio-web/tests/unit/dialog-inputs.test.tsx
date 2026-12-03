// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { A2uiSurface } from '@a2ui/react';
import { allSelected, clampSliderValue, toggleAllOptions } from '../../src/dialog/catalog';
import { buildSurface, surfaceData } from '../../src/dialog/surface';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const picker = (id: string, extra: Record<string, unknown> = {}) => ({
    id, component: 'ChoicePicker', label: id, variant: 'multipleSelection', value: { '@path': `/${id}` },
    options: [{ label: 'AI', value: 'ai' }, { label: 'Tools', value: 'tools' }, { label: 'News', value: 'news' }],
    ...extra
});

let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = undefined;
    host = undefined;
});

/** Renders a surface and returns its container and the live data model. */
function render(components: unknown[], dataModel: Record<string, unknown>) {
    const built = buildSurface({ components: [{ id: 'root', component: 'Column', children: components.map(component => (component as { id: string }).id) }, ...components], dataModel });
    expect(built.problems).toEqual([]);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<A2uiSurface surface={built.surface!} />));
    return { host, data: () => surfaceData(built.surface, {}) };
}

const click = (element: Element | null | undefined) => act(() => (element as HTMLElement).click());

function type(input: HTMLInputElement, text: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
        setter.call(input, text);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

describe('dialog input helpers', () => {
    it('select-all is on only while every option is marked; it marks all, then clears them and keeps typed values', () => {
        const options = ['a', 'b', 'c'];
        expect(allSelected(options, ['a', 'b'])).toBe(false);
        expect(allSelected(options, ['c', 'b', 'a'])).toBe(true);
        expect(toggleAllOptions(options, ['b', 'mine'])).toEqual(['a', 'b', 'c', 'mine']);
        expect(toggleAllOptions(options, ['a', 'b', 'c', 'mine'])).toEqual(['mine']);
    });

    it('the slider value is clamped to its limits and step', () => {
        expect(clampSliderValue(12, 1, 5, 4)).toBe(5);
        expect(clampSliderValue(-3, 1, 5, 4)).toBe(1);
        expect(clampSliderValue(3.4, 1, 5, 4)).toBe(3);
        expect(clampSliderValue(0.35, 0, 1, 10)).toBe(0.4);
        expect(clampSliderValue(42.5, 0, 100)).toBe(42.5);
        expect(clampSliderValue(Number.NaN, 0, 100)).toBeUndefined();
    });
});

describe('dialog inputs rendered', () => {
    it('a multiple choice with three options shows select-all, on only while every option is marked', () => {
        const view = render([picker('tags')], { tags: [] });
        const selectAll = view.host.querySelector('.fs-dlg-selectall input') as HTMLInputElement;
        expect(selectAll).toBeTruthy();
        expect(selectAll.checked).toBe(false);
        click(selectAll);
        expect(view.data().tags).toEqual(['ai', 'tools', 'news']);
        expect((view.host.querySelector('.fs-dlg-selectall input') as HTMLInputElement).checked).toBe(true);
        click([...view.host.querySelectorAll('.fs-dlg-chip')].find(chip => chip.textContent === 'Tools'));
        expect((view.host.querySelector('.fs-dlg-selectall input') as HTMLInputElement).checked).toBe(false);
        click(view.host.querySelector('.fs-dlg-selectall input'));
        click(view.host.querySelector('.fs-dlg-selectall input'));
        expect(view.data().tags).toEqual([]);
    });

    it('no select-all for a single choice or fewer than three options', () => {
        const view = render([
            picker('single', { variant: 'mutuallyExclusive' }),
            picker('two', { options: [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }] })
        ], { single: [], two: [] });
        expect(view.host.querySelector('.fs-dlg-selectall')).toBeNull();
    });

    it('"Other" reveals a text box whose text is the typed value, on single and multiple choice', () => {
        const view = render([picker('tags'), picker('channel', { variant: 'mutuallyExclusive' })], { tags: ['ai'], channel: ['news'] });
        const others = view.host.querySelectorAll('[data-other]');
        expect(others).toHaveLength(2);
        expect(view.host.querySelector('.fs-dlg-other')).toBeNull();

        click(others[0]);
        type(view.host.querySelector('.fs-dlg-other') as HTMLInputElement, 'Local events');
        expect(view.data().tags).toEqual(['ai', 'Local events']);
        expect((view.host.querySelector('.fs-dlg-other') as HTMLInputElement).maxLength).toBe(200);
        click(view.host.querySelectorAll('[data-other]')[0]);
        expect(view.data().tags).toEqual(['ai']);

        click(view.host.querySelectorAll('[data-other]')[1]);
        expect(view.data().channel).toEqual([]);
        type(view.host.querySelector('.fs-dlg-other') as HTMLInputElement, 'Podcast');
        expect(view.data().channel).toEqual(['Podcast']);
        click([...view.host.querySelectorAll('.fs-dlg-chip')].filter(chip => chip.textContent === 'AI')[1]);
        expect(view.data().channel).toEqual(['ai']);
        expect(view.host.querySelector('.fs-dlg-other')).toBeNull();
    });

    it('no "Other" where acceptTypedValue is false', () => {
        const view = render([picker('tags', { acceptTypedValue: false })], { tags: [] });
        expect(view.host.querySelector('[data-other]')).toBeNull();
    });

    it('the slider has a number box bound to the same value, clamped to its limits and step', () => {
        const view = render([{ id: 'priority', component: 'Slider', label: 'Priority', min: 1, max: 5, steps: 4, value: { '@path': '/priority' } }], { priority: 3 });
        const box = view.host.querySelector('.fs-dlg-slider__number') as HTMLInputElement;
        expect(box.value).toBe('3');
        type(box, '4');
        expect(view.data().priority).toBe(4);
        expect((view.host.querySelector('.fs-dlg-slider') as HTMLInputElement).value).toBe('4');
        type(box, '9');
        expect(view.data().priority).toBe(4);
        act(() => box.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
        expect(view.data().priority).toBe(5);
        expect((view.host.querySelector('.fs-dlg-slider__number') as HTMLInputElement).value).toBe('5');
        type(box, '-2');
        act(() => box.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
        expect(view.data().priority).toBe(1);
    });
});
