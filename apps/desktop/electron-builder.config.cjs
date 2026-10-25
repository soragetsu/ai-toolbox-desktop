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

// macOS 签名 / 公证可选：配置了证书（CSC_LINK 或钥匙串里的 CSC_NAME）才签名，并在提供 APPLE_ID 等变量时公证；
// 否则跳过正式签名，只做 ad-hoc 签名（Apple Silicon 要求可执行文件至少带 ad-hoc 签名），见 docs/RELEASE.md「macOS」
const signMac = Boolean(process.env.CSC_LINK || process.env.CSC_NAME)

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
  npmRebuild: false, // 无原生模块
  win: {
    // 随安装包内置 FFmpeg（CI 中由 scripts/fetch-ffmpeg.ps1 下载到 resources/bin/）；mac 版按架构取 resources/bin/darwin-*，见 mac.extraResources
    extraResources: [{ from: 'resources/bin', to: 'bin', filter: ['**/*', '!.gitkeep', '!darwin-*{,/**/*}'] }, { from: 'resources/fonts', to: 'fonts' }],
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
  mac: {
    // zip 供 electron-updater 使用；arm64 / x64 一次打出，latest-mac.yml 同时包含两个架构
    target: [
      { target: 'dmg', arch: ['arm64', 'x64'] },
      { target: 'zip', arch: ['arm64', 'x64'] },
    ],
    icon: 'build/icon.png', // 512×512 png，由 electron-builder 转 icns
    category: 'public.app-category.productivity',
    artifactName: 'AI-Toolbox-${version}-${arch}.${ext}',
    // 内置对应架构的 FFmpeg（scripts/fetch-ffmpeg-mac.sh 下载到 resources/bin/darwin-arm64 / darwin-x64）
    extraResources: [{ from: 'resources/bin/darwin-${arch}', to: 'bin', filter: ['**/*'] }, { from: 'resources/fonts', to: 'fonts' }],
    identity: signMac ? undefined : null,
    hardenedRuntime: signMac,
    gatekeeperAssess: false,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    // 公证：签名时由 APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID（或 APPLE_API_KEY*）触发，未配置则跳过
    notarize: signMac,
  },
  dmg: {
    artifactName: 'AI-Toolbox-${version}-${arch}.${ext}',
  },
  // 未签名的 mac 包做 ad-hoc 签名：electron-builder 改写 Info.plist 后原签名失效，Apple Silicon 上会提示「已损坏」
  afterPack: async (context) => {
    if (context.electronPlatformName !== 'darwin' || signMac || process.platform !== 'darwin') return
    const app = require('node:path').join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
    require('node:child_process').execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
  },
  publish: publishConfig(),
}
