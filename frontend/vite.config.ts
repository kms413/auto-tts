import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The React Compiler runs in both dev and production. It memoizes components
// and hooks automatically, so the timeline's high-frequency updates do less
// work without hand-written memoisation.
export default defineConfig({
  plugins: [
    react({
      babel: {
        plugins: [['babel-plugin-react-compiler', { target: '19' }]],
      },
    }),
  ],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8000',
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom'],
        },
      },
    },
  },
})
