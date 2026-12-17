import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * The meeting content script must be ONE classic script (content scripts cannot load ES-module chunks), so it is built on
 * its own, after the main build, as an IIFE into the same dist/ (emptyOutDir off, no public/ copy).
 */
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    sourcemap: true,
    lib: {
      entry: here('src/meet/content.ts'),
      formats: ['iife'],
      name: 'MinuvoMeetingContent',
      fileName: () => 'content-meeting.js',
    },
  },
});
