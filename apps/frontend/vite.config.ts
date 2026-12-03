import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@bms/shared/jv': path.resolve(__dirname, '../../packages/shared/src/jv/index.ts'),
      '@bms/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
    },
  },
  ssr: {
    resolve: { externalConditions: ['node', 'module-sync'] },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
})
