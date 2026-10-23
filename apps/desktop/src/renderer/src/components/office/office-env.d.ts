// 渲染进程没有引入 vite/client 类型，这里只声明办公室素材用到的 import.meta.glob
interface ImportMeta {
  glob(pattern: string, opts: { eager: true; query: '?url'; import: 'default' }): Record<string, string>
}
