import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

// 工作区内的插件是 TS 源码，需要打进主进程 bundle，不能 external
const bundled = ['@toolbox/agent', '@toolbox/office', '@toolbox/plugin-sdk', '@toolbox/plugin-image', '@toolbox/plugin-editor', '@toolbox/plugin-service', '@toolbox/plugin-leads', '@toolbox/plugin-analyze', '@toolbox/plugin-web', '@toolbox/plugin-clone', '@toolbox/plugin-render-kit']

export default defineConfig({
  main: { plugins: [externalizeDepsPlugin({ exclude: bundled })] },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { input: { index: resolve('src/preload/index.ts'), 'douyin-view': resolve('src/preload/douyin-view.ts') } } },
  },
  renderer: {
    resolve: { alias: { '@': resolve('src/renderer/src') } },
    plugins: [react()],
  },
})
