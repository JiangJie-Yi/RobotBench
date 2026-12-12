import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// SharedArrayBuffer（即時控制用）需要這兩個標頭；正式主機也要設定
const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
export default defineConfig({
  // GitHub Pages 的網址在 /RobotBench/ 底下；部署流程會設 PAGES_BASE
  base: process.env.PAGES_BASE ?? '/',
  plugins: [react()],
  server: { headers, port: 5190, strictPort: true },
  preview: { headers },
  worker: { format: 'es' },
  // @yowasp/clang（C++ 編譯器）用 new URL('./x.wasm', import.meta.url) 找自己的檔案，預先打包會讓路徑壞掉
  optimizeDeps: { exclude: ['@mujoco/mujoco', '@micropython/micropython-webassembly-pyscript', '@yowasp/clang'] },
});
