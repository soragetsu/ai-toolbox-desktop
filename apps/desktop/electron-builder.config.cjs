// electron-builder 配置（用 JS 以便通过环境变量切换更新源）
//
// 更新源切换：TOOLBOX_PUBLISH=github（默认）| generic | none
//   github  ：GitHub Releases。仓库为私有时，终端用户无法匿名下载，自动更新只适合内部测试（见 docs/RELEASE.md）
//   generic ：自建更新服务器 / 对象存储（OSS / COS / S3 / R2 + CDN），需设置 TOOLBOX_UPDATE_URL，
//             例如 https://download.example.com/ai-toolbox/win/  ——把 release/ 下的 exe、latest.yml、*.blockmap 上传到该目录即可
//   none    ：不写入更新配置（打出的包不会检查更新）
const provider = process.env.TOOLBOX_PUBLISH || 'github'

function publishConfig() {
  if (provider === 'none') return null
  if (provider === 'generic') {
    const url = process.env.TOOLBOX_UPDATE_URL
    if (!url) throw new Error('TOOLBOX_PUBLISH=generic 需要设置 TOOLBOX_UPDATE_URL')
    return { provider: 'generic', url, channel: process.env.TOOLBOX_UPDATE_CHANNEL || 'latest' }
  }
  return {
    provider: 'github',
    owner: process.env.TOOLBOX_GH_OWNER || 'soragetsu',
    repo: process.env.TOOLBOX_GH_REPO || 'ai-toolbox-desktop',
    private: process.env.TOOLBOX_GH_PRIVATE !== 'false',
    releaseType: 'release',
  }
}

// hoisted 布局下 electron 装在仓库根 node_modules，electron-builder 不一定能自动推断版本，这里显式读取
const electronVersion = require(require.resolve('electron/package.json', { paths: [__dirname] })).version

// 产品名（暂定）只在 package.json 的 productName 里改；与 src/shared/brand.ts 的 BRAND.name 保持一致
const { productName } = require('./package.json')

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'com.toolbox.desktop',
  productName,
  electronVersion,
  copyright: `Copyright © ${new Date().getFullYear()} ${productName}`,
  directories: { output: 'release', buildResources: 'build' },
  // 主进程 / preload / renderer 均由 electron-vite 打包到 out/；
  // 工作区 TS 插件已被打进 out/main/index.js，运行时只需 dependencies 里的 electron-updater
  files: ['out/**', 'package.json', '!**/*.map'],
  asar: true,
  // 随安装包内置 FFmpeg（CI 中由 scripts/fetch-ffmpeg.ps1 下载到 resources/bin/）
  extraResources: [{ from: 'resources/bin', to: 'bin', filter: ['**/*', '!.gitkeep'] }],
  npmRebuild: false, // 无原生模块
  win: {
    target: [
      { target: 'nsis', arch: ['x64'] },
      { target: 'portable', arch: ['x64'] },
    ],
    icon: 'build/icon.ico',
    // 可执行文件用 ASCII 名，避免部分杀软 / 命令行工具对中文路径的兼容问题；快捷方式仍显示中文名
    executableName: 'AI-Toolbox',
    // 代码签名：设置 CSC_LINK / CSC_KEY_PASSWORD 即自动签名（见 docs/RELEASE.md）
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: productName,
    uninstallDisplayName: `${productName} \${version}`,
    installerIcon: 'build/icon.ico',
    uninstallerIcon: 'build/icon.ico',
    installerSidebar: 'build/installerSidebar.bmp',
    uninstallerSidebar: 'build/installerSidebar.bmp',
    installerHeader: 'build/installerHeader.bmp',
    installerLanguages: ['zh_CN'],
    language: '2052',
    deleteAppDataOnUninstall: false,
    artifactName: 'AI-Toolbox-Setup-${version}.${ext}',
  },
  portable: {
    artifactName: 'AI-Toolbox-Portable-${version}.${ext}',
  },
  publish: publishConfig(),
}
