import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// A separate document root. Never copy v3 demo rasters, downloads or observations.
export default defineConfig({
  root: 'extract',
  base: './',
  publicDir: 'public',
  plugins: [svelte({ configFile: '../svelte.config.js' })],
  build: { target: 'es2022', outDir: '../dist-extract', emptyOutDir: true },
});
