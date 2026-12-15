import { globalAgent } from 'node:https';
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
  plugins: [svelte()], base: './',
  server: {
    allowedHosts: ['terminal.local'],
    // Mirror the two read-only catalogue aliases used by the data subdomain.
    proxy: {
      ...(process.env.SNOWCAST_NETCDF === '1' && { '^/api/exports(?:/|$)': 'http://127.0.0.1:8765' }),
      '^/snowcast/(?:site|data/[a-z0-9_-]+/catalog)\\.json$': {
        target: 'https://snowcast.ca', changeOrigin: true, agent: globalAgent,
        rewrite: path => path.replace(/^\/snowcast\//, '/v3/'),
      },
    },
  },
  build: { target: 'es2022', rolldownOptions: { input: { explorer: 'index.html', downloads: 'downloads.html', about: 'about.html' } } },
});
