import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: '/stadium-edit/',
  // The auto-draft worker pulls its speech library in with a dynamic import.
  worker: { format: 'es' },
})
