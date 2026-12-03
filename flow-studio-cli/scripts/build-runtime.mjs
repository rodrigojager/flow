// Builds the Flow runtime bundle that `flow pack` turns into a Node single executable application (ADR-0006).
// Run after the TypeScript build (`lib/`) and the Studio build: `npm run build:runtime`.
//
// Output, `lib/runtime/`:
//   files/lib/index.js     esbuild bundle of the CLI, engine and npm dependencies (CommonJS, minified)
//   files/lib/web/...      the Studio build
//   files/templates/...    flow templates
//   files/src/provider-catalog.snapshot.json.gz
//   sea/<key>              assets read in place with sea.getAsset (resvg wasm, chart font, echarts)
//   sea-main.cjs           SEA entry: extracts files/ once per build id, then loads the bundle
//   runtime.json           { version, buildId, files, seaAssets }
//   icons.json             the Studio's stroke icon set, for the pack icon library
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cliDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const libDir = path.join(cliDir, 'lib');
const outDir = path.join(libDir, 'runtime');
const filesDir = path.join(outDir, 'files');
const cliRequire = createRequire(path.join(libDir, 'index.js'));

if (!existsSync(path.join(libDir, 'index.js'))) {
    console.error('build-runtime: lib/index.js not found; build the CLI first (tsc -b).');
    process.exit(1);
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(filesDir, { recursive: true });

// Modules of this package read files next to them through __dirname. In the bundle every module shares the bundle's
// folder, so each `__dirname` of a module under lib/ becomes its own folder inside the extracted runtime, which has
// the same layout as the package (lib/, templates/, src/).
const libDirname = {
    name: 'flow-lib-dirname',
    setup(builder) {
        builder.onLoad({ filter: /\.js$/ }, async args => {
            const relative = path.relative(libDir, path.dirname(args.path));
            if (relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
            const source = readFileSync(args.path, 'utf8');
            if (!source.includes('__dirname')) return undefined;
            const folder = ['lib', ...relative.split(path.sep).filter(Boolean)].join('/');
            return { contents: source.replace(/\b__dirname\b/g, `__flowRuntimeDir(${JSON.stringify(folder)})`), loader: 'js' };
        });
    }
};

const bundleFile = path.join(filesDir, 'lib', 'index.js');
const started = Date.now();
await build({
    entryPoints: [path.join(libDir, 'index.js')],
    outfile: bundleFile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    minify: true,
    legalComments: 'none',
    logLevel: 'error',
    // postject only serves the Node < 25.5 pack path, which never runs inside the runtime. The ngrok SDK is a native
    // module; packaged apps do not offer the tunnel.
    external: ['postject', '@ngrok/ngrok'],
    banner: { js: 'const __flowRuntimeDir = folder => require("node:path").join(__dirname, "..", folder);' },
    plugins: [libDirname]
});

const files = ['lib/index.js'];
const copyTree = (from, prefix) => {
    for (const entry of readdirSync(from, { withFileTypes: true })) {
        const source = path.join(from, entry.name);
        const key = `${prefix}/${entry.name}`;
        if (entry.isDirectory()) copyTree(source, key);
        else if (entry.isFile()) {
            mkdirSync(path.dirname(path.join(filesDir, key)), { recursive: true });
            cpSync(source, path.join(filesDir, key));
            files.push(key);
        }
    }
};

const webCandidates = [path.join(cliDir, '..', 'flow-studio-web', 'dist'), path.join(libDir, 'web')];
const webDir = webCandidates.find(candidate => existsSync(path.join(candidate, 'index.html')));
if (!webDir) {
    console.error(`build-runtime: the Studio build was not found (looked in: ${webCandidates.join(', ')}).`);
    process.exit(1);
}
copyTree(webDir, 'lib/web');
copyTree(path.join(cliDir, 'templates'), 'templates');
mkdirSync(path.join(filesDir, 'src'), { recursive: true });
cpSync(path.join(cliDir, 'src', 'provider-catalog.snapshot.json.gz'), path.join(filesDir, 'src', 'provider-catalog.snapshot.json.gz'));
files.push('src/provider-catalog.snapshot.json.gz');

// Chart assets are read with sea.getAsset(seaKey) inside the runtime (see features/chart/chart-service.ts).
const { FLOW_CHART_ASSETS } = cliRequire('./features/chart/chart-service.js');
const seaAssets = {};
mkdirSync(path.join(outDir, 'sea'), { recursive: true });
for (const asset of Object.values(FLOW_CHART_ASSETS)) {
    cpSync(cliRequire.resolve(asset.module), path.join(outDir, 'sea', asset.seaKey));
    seaAssets[asset.seaKey] = `sea/${asset.seaKey}`;
}

const hash = createHash('sha256');
for (const key of [...files].sort()) hash.update(key).update(readFileSync(path.join(filesDir, ...key.split('/'))));
for (const key of Object.keys(seaAssets).sort()) hash.update(key).update(readFileSync(path.join(outDir, seaAssets[key])));
const buildId = hash.digest('hex').slice(0, 16);
const { version } = JSON.parse(readFileSync(path.join(cliDir, 'package.json'), 'utf8'));
writeFileSync(path.join(outDir, 'runtime.json'), `${JSON.stringify({ version, buildId, files, seaAssets }, null, 2)}\n`);

// The pack icon library is the Studio's stroke icon set; one parser reads it (features/pack/icon.ts).
const studioIcons = path.join(cliDir, '..', 'flow-studio-web', 'src', 'design', 'icons.tsx');
if (existsSync(studioIcons)) {
    const { parseStudioIcons } = cliRequire('./features/pack/icon.js');
    const icons = parseStudioIcons(readFileSync(studioIcons, 'utf8'));
    if (Object.keys(icons).length < 10) {
        console.error(`build-runtime: only ${Object.keys(icons).length} icons read from ${studioIcons}.`);
        process.exit(1);
    }
    writeFileSync(path.join(outDir, 'icons.json'), JSON.stringify(icons));
}

writeFileSync(path.join(outDir, 'sea-main.cjs'), `// SEA entry of the Flow runtime: extract the files once per build id, then run the bundled CLI from there.
'use strict';
const sea = require('node:sea');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');

const runtime = JSON.parse(sea.getAsset('runtime.json', 'utf8'));
const base = process.env.LOCALAPPDATA || path.join(os.homedir(), '.cache');
const root = path.join(base, 'flow', 'sea', runtime.buildId);
const marker = path.join(root, '.complete');
if (!fs.existsSync(marker)) {
    const staging = root + '.' + process.pid + '.tmp';
    fs.rmSync(staging, { recursive: true, force: true });
    for (const key of runtime.files) {
        const target = path.join(staging, ...key.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, new Uint8Array(sea.getAsset(key)));
    }
    fs.writeFileSync(path.join(staging, '.complete'), '');
    try {
        fs.mkdirSync(path.dirname(root), { recursive: true });
        fs.renameSync(staging, root);
    } catch (error) {
        // Another process extracted the same build first: keep its copy.
        fs.rmSync(staging, { recursive: true, force: true });
        if (!fs.existsSync(marker)) throw error;
    }
}
createRequire(path.join(root, 'lib', 'sea-main.js'))('./index.js');
`);

const size = statSync(bundleFile).size;
console.log(`build-runtime: ${files.length} files, bundle ${(size / 1024).toFixed(0)} KiB, build ${buildId} in ${Date.now() - started} ms`);
