import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// SharedArrayBuffer（即時控制用）需要這兩個標頭；正式主機也要設定
const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
export default defineConfig({
  plugins: [react()],
  server: { headers, port: 5190, strictPort: true },
  preview: { headers },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@mujoco/mujoco', '@micropython/micropython-webassembly-pyscript'] },
});
