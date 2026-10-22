/**
 * 产品名（暂定）。主进程与渲染层共用这一份；改名时还要同步：
 * apps/desktop/package.json 的 productName（electron-builder 的 productName / 快捷方式 / 卸载名都从它读）、
 * renderer/index.html 的 <title>、build/icon-src/installer*.svg 里的文字（改完运行 generate.sh）。
 */
export const BRAND = {
  /** 完整名：窗口标题、登录页、安装器、关于 */
  name: 'Helabogen',
  /** 简称：侧栏、标题栏等空间紧的地方 */
  short: 'Hela',
  /** 副标题 */
  tagline: '营销工作台',
  /** 原名。userData 目录仍用它，保证老用户的设置、登录状态、素材不丢（见 main/index.ts） */
  legacyName: 'AI 工具箱',
} as const
