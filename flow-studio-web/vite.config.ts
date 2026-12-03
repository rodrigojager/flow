import tailwind from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `flow serve` serves this build at `/` and answers every other non-API path with index.html,
// so assets use absolute URLs. During `npm run dev`, set FLOW_SERVE_URL to proxy the API to a running `flow serve`.
export default defineConfig({
    base: '/',
    plugins: [react(), tailwind()],
    // Hoisted dependencies (radix-ui, @xyflow/react) must use this package's React 19, not the workspace root's React 18.
    resolve: { dedupe: ['react', 'react-dom'] },
    build: {
        outDir: 'dist',
        emptyOutDir: true,
        chunkSizeWarningLimit: 1500
    },
    server: process.env.FLOW_SERVE_URL ? { proxy: { '/api': process.env.FLOW_SERVE_URL } } : undefined
});
