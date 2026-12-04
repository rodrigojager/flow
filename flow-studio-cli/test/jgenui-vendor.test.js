'use strict';

// The jgenui archives in vendor/jgenui/ (ADR-0016): the packages load in Node, carry the versions in VERSIONS, and the lock file
// resolves every @jgenui entry from the archives, never from a registry and never a closed package.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPOSITORY = path.resolve(__dirname, '../..');
const VENDOR = path.join(REPOSITORY, 'vendor', 'jgenui');
const OPEN_PACKAGES = ['core', 'catalog', 'text', 'kit', 'react', 'generator'];
/** The vendored version of each open package (jgenui commit ecb0de7). */
const VERSIONS = { core: '0.3.0', catalog: '0.4.0', text: '0.3.0', kit: '0.4.0', react: '0.4.0', generator: '0.4.0' };
const CLOSED_PACKAGES = ['engine', 'server', 'host', 'elements'];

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

/** The dialog as a recipe of the base catalog, its placeholders filled as a run would fill them. */
function dialogRecipe(core, catalog) {
    const filled = JSON.parse(JSON.stringify(FLOW_DIALOG).replace(/\{\{draft\.name\}\}/g, 'Launch').replace(/\{\{draft\.author\}\}/g, 'Ana'));
    return {
        jgenui: 1,
        kind: 'dialog',
        catalog: core.catalogRef(catalog.baseCatalog),
        title: filled.title,
        message: filled.message,
        surface: filled.surface,
        actions: filled.actions.map(({ id, label, style, skipValidation }) => ({ id, label, ...(style ? { style } : {}), ...(skipValidation ? { skipValidation } : {}) }))
    };
}

test('core, catalog, text and generator load with require, each at its vendored version', () => {
    for (const name of ['core', 'catalog', 'text', 'generator']) {
        const loaded = require(`@jgenui/${name}`);
        assert.ok(loaded && typeof loaded === 'object', name);
        const entry = require.resolve(`@jgenui/${name}`);
        const manifest = JSON.parse(fs.readFileSync(path.join(entry.slice(0, entry.lastIndexOf(`${path.sep}dist${path.sep}`)), 'package.json'), 'utf8'));
        assert.equal(manifest.version, VERSIONS[name], name);
    }
});

test('the first-use accessors return the packages', () => {
    const shared = require('flow-studio-shared');
    const { jgenuiText, jgenuiGenerator } = require('../lib/jgenui');
    assert.equal(shared.jgenuiCore(), require('@jgenui/core'));
    assert.equal(shared.jgenuiCatalog(), require('@jgenui/catalog'));
    assert.equal(jgenuiText(), require('@jgenui/text'));
    assert.equal(jgenuiGenerator(), require('@jgenui/generator'));
});

test('the base catalog is jgenui-base@0.1.0 and the Flow dialog fixture validates with no problem', () => {
    const core = require('@jgenui/core');
    const catalog = require('@jgenui/catalog');
    assert.equal(core.catalogRef(catalog.baseCatalog), 'jgenui-base@0.1.0');
    assert.deepEqual(core.validateRecipe(dialogRecipe(core, catalog), { catalog: catalog.baseCatalog }), []);
});

test('vendor/jgenui holds the six vendored archives only', () => {
    const archives = fs.readdirSync(VENDOR).filter(file => file.endsWith('.tgz')).sort();
    assert.deepEqual(archives, OPEN_PACKAGES.map(name => `jgenui-${name}-${VERSIONS[name]}.tgz`).sort());
    assert.ok(!archives.some(file => file.includes('0.1.0')));
});

test('every @jgenui entry of the lock file is its vendored version from vendor/jgenui, and no closed package is locked', () => {
    const lock = JSON.parse(fs.readFileSync(path.join(REPOSITORY, 'package-lock.json'), 'utf8'));
    const entries = Object.entries(lock.packages).filter(([key]) => /(^|\/)node_modules\/@jgenui\/[^/]+$/.test(key));
    assert.ok(entries.length >= OPEN_PACKAGES.length, 'every open package is locked');
    const locked = new Set();
    for (const [key, entry] of entries) {
        const name = key.slice(key.lastIndexOf('@jgenui/') + '@jgenui/'.length);
        locked.add(name);
        assert.equal(entry.version, VERSIONS[name], key);
        assert.equal(entry.resolved, `file:vendor/jgenui/jgenui-${name}-${VERSIONS[name]}.tgz`, key);
    }
    assert.deepEqual([...locked].sort(), [...OPEN_PACKAGES].sort());
    for (const name of CLOSED_PACKAGES) {
        assert.ok(!Object.keys(lock.packages).some(key => key.endsWith(`@jgenui/${name}`)), `no @jgenui/${name}`);
    }
});

test('the generator and the document and database libraries are heavy modules', () => {
    const { FLOW_HEAVY_MODULES } = require('../lib/heavy-modules');
    for (const name of ['@jgenui/generator', 'pdfjs-dist', 'mammoth', 'exceljs', 'pdf-lib', '@pdf-lib/fontkit', 'docx', 'pptxgenjs', 'marked', 'pg', 'mssql', 'mysql2']) {
        assert.ok(FLOW_HEAVY_MODULES.includes(name), name);
    }
});
