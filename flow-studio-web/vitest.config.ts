import { defineConfig } from 'vitest/config';

export default defineConfig({
    resolve: { dedupe: ['react', 'react-dom'] },
    test: {
        include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.test.tsx'],
        // Rendered tests: the hoisted A2UI renderer must use this package's React 19, as in vite.config.ts.
        server: { deps: { inline: ['@a2ui/react'] } },
        environment: 'node'
    }
});
