import type { ToolboxApi } from '../../preload'
declare global {
  interface Window { toolbox: ToolboxApi }
}
export {}
