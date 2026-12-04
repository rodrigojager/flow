// @vitest-environment jsdom
// The vendored jgenui packages in the Studio (ADR-0016): RecipeView draws jgenui's Flow dialog fixture with the base
// catalog and its own renderers inside a [data-jgenui] root, sharing this package's React 19 and one zod.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { catalogRef, validateRecipe, type Recipe } from '@jgenui/core';
import { baseCatalog } from '@jgenui/catalog';
import { RecipeView } from '@jgenui/react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no ResizeObserver; the kit's sized controls only need it to exist.
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

/** jgenui's Flow dialog fixture (packages/open/core/tests/fixtures/flow-dialog.json at commit 2a2dbfe), copied. */
const FLOW_DIALOG = {
    "title": "Publish {{draft.name}}?",
    "message": "Draft by {{draft.author}}",
    "show": [
        {
            "kind": "markdown",
            "from": "draft.body",
            "title": "Draft"
        },
        {
            "kind": "table",
            "from": "draft.rows"
        }
    ],
    "surface": {
        "components": [
            {
                "id": "root",
                "component": "Column",
                "children": [
                    "slug",
                    "notify",
                    "channel",
                    "tags",
                    "priority",
                    "publishAt",
                    "comment"
                ]
            },
            {
                "id": "slug",
                "component": "TextField",
                "label": "Slug for {{draft.name}}",
                "value": {
                    "@path": "/slug"
                },
                "@checks": [
                    {
                        "condition": {
                            "@call": "required",
                            "args": {
                                "value": {
                                    "@path": "/slug"
                                }
                            }
                        },
                        "message": "Slug is required."
                    },
                    {
                        "condition": {
                            "@call": "regex",
                            "args": {
                                "value": {
                                    "@path": "/slug"
                                },
                                "pattern": "^[a-z0-9][a-z0-9-]*$"
                            }
                        },
                        "message": "Use lowercase letters, digits and dashes."
                    }
                ]
            },
            {
                "id": "notify",
                "component": "CheckBox",
                "label": "Notify subscribers",
                "value": {
                    "@path": "/notify"
                }
            },
            {
                "id": "channel",
                "component": "ChoicePicker",
                "label": "Channel",
                "variant": "mutuallyExclusive",
                "value": {
                    "@path": "/channel"
                },
                "options": [
                    {
                        "label": "Blog",
                        "value": "blog"
                    },
                    {
                        "label": "Newsletter",
                        "value": "newsletter"
                    }
                ],
                "@checks": [
                    {
                        "condition": {
                            "@call": "required",
                            "args": {
                                "value": {
                                    "@path": "/channel"
                                }
                            }
                        },
                        "message": "Pick a channel."
                    }
                ]
            },
            {
                "id": "tags",
                "component": "ChoicePicker",
                "label": "Tags",
                "variant": "multipleSelection",
                "value": {
                    "@path": "/tags"
                },
                "options": [
                    {
                        "label": "AI",
                        "value": "ai"
                    },
                    {
                        "label": "Tools",
                        "value": "tools"
                    },
                    {
                        "label": "News",
                        "value": "news"
                    }
                ],
                "@checks": [
                    {
                        "condition": {
                            "@call": "maxItems",
                            "args": {
                                "value": {
                                    "@path": "/tags"
                                },
                                "max": 2
                            }
                        },
                        "message": "Pick at most two tags."
                    }
                ]
            },
            {
                "id": "priority",
                "component": "Slider",
                "label": "Priority",
                "min": 1,
                "max": 5,
                "steps": 4,
                "value": {
                    "@path": "/priority"
                }
            },
            {
                "id": "publishAt",
                "component": "DateTimeInput",
                "label": "Publish at",
                "value": {
                    "@path": "/publishAt"
                }
            },
            {
                "id": "comment",
                "component": "TextField",
                "variant": "longText",
                "label": "Comment",
                "value": {
                    "@path": "/comment"
                }
            }
        ],
        "dataModel": {
            "slug": "",
            "notify": false,
            "channel": [],
            "tags": [],
            "priority": 3,
            "publishAt": "",
            "comment": ""
        }
    },
    "actions": [
        {
            "id": "approve",
            "label": "Approve",
            "style": "primary",
            "next": "publish"
        },
        {
            "id": "redo",
            "label": "Redo",
            "skipValidation": true,
            "next": "rewrite"
        },
        {
            "id": "discard",
            "label": "Discard",
            "style": "danger",
            "decision": "fail"
        }
    ],
    "channels": [
        "studio",
        "cli"
    ],
    "outputPath": "review.answer"
};

/** The labels of the fixture's seven inputs, its placeholders filled as a run fills them. */
const INPUT_LABELS = ['Slug for Launch', 'Notify subscribers', 'Channel', 'Tags', 'Priority', 'Publish at', 'Comment'];

function fixtureRecipe(): Recipe {
    const filled = JSON.parse(JSON.stringify(FLOW_DIALOG).replace(/\{\{draft\.name\}\}/g, 'Launch').replace(/\{\{draft\.author\}\}/g, 'Ana'));
    return {
        jgenui: 1,
        kind: 'dialog',
        catalog: catalogRef(baseCatalog),
        title: filled.title,
        message: filled.message,
        surface: filled.surface,
        actions: filled.actions.map(({ id, label, style, skipValidation }: { id: string; label: string; style?: string; skipValidation?: boolean }) => ({
            id, label, ...(style ? { style } : {}), ...(skipValidation ? { skipValidation } : {})
        }))
    } as Recipe;
}

let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = undefined;
    host = undefined;
});

describe('jgenui archives in the Studio', () => {
    it('validates the fixture against the base catalog jgenui-base@0.1.0', () => {
        expect(catalogRef(baseCatalog)).toBe('jgenui-base@0.1.0');
        expect(validateRecipe(fixtureRecipe(), { catalog: baseCatalog })).toEqual([]);
    });

    it('renders RecipeView of the fixture inside a [data-jgenui] root with its seven inputs', () => {
        host = document.createElement('div');
        host.setAttribute('data-jgenui', '');
        document.body.append(host);
        root = createRoot(host);
        act(() => root!.render(<RecipeView recipe={fixtureRecipe()} portalContainer={host} />));
        const markup = host.innerHTML;
        expect(markup).toContain('Publish Launch?');
        for (const label of INPUT_LABELS) expect(host.textContent).toContain(label);
        expect(host.querySelectorAll('input, textarea, button[role="checkbox"], [role="slider"]').length).toBeGreaterThanOrEqual(INPUT_LABELS.length);
        for (const action of ['Approve', 'Redo', 'Discard']) expect(host.textContent).toContain(action);
    });
});
