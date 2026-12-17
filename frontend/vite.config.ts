import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
// Browser-only demo: no backend, so no /api proxy. Parsing, scoring,
// suggestions and export all run client-side (see src/engine).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
  }
})
