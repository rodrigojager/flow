import { defineConfig } from 'vitest/config';

/** React libraries the kit uses that npm hoists beside the workspace root's React 18 (matched on the module path). */
const KIT_REACT_LIBRARIES = [
    /radix-ui/, /floating-ui/, /lucide-react/, /cmdk/, /sonner/, /vaul/, /react-day-picker/, /react-resizable-panels/, /embla-carousel/,
    /input-otp/, /next-themes/, /react-remove-scroll/, /react-style-singleton/, /use-callback-ref/, /use-sidecar/, /react-compiler-runtime/
];

export default defineConfig({
    resolve: {
        dedupe: ['react', 'react-dom', 'zod', '@jgenui/core', '@jgenui/catalog'],
        // lucide-react's "node" export is CommonJS, which Node loads with the root's React 18; its ES build is inlined
        // with this package's React 19 (the kit's check marks, as in the browser build).
        alias: [{ find: /^lucide-react$/, replacement: 'lucide-react/dist/esm/lucide-react.mjs' }]
    },
    test: {
        include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.test.tsx'],
        // Rendered tests: the hoisted A2UI renderer, jgenui's renderer and kit, and the kit's hoisted React libraries must
        // use this package's React 19 and one zod, as in vite.config.ts.
        server: { deps: { inline: ['@a2ui/react', '@jgenui/react', '@jgenui/kit', ...KIT_REACT_LIBRARIES] } },
        environment: 'node'
    }
});
