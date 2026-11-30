import { defineConfig } from 'vite';
import solidPlugin from '@solidjs/vite-plugin';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [tailwindcss(), solidPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
});
