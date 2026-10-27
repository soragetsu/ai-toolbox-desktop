# 发版与打包指南

## 产物

| 文件 | 说明 |
| --- | --- |
| `AI-Toolbox-Setup-x.y.z.exe` | NSIS 安装包（可选安装目录、桌面/开始菜单快捷方式、简体中文界面），支持自动更新 |
| `AI-Toolbox-Portable-x.y.z.exe` | 便携版，免安装、双击即用，**不支持自动更新** |
| `latest.yml`、`*.blockmap` | electron-updater 的更新元数据与差分下载块表，必须和安装包一起上传到更新源 |

安装包内置 FFmpeg（`resources/bin/ffmpeg.exe`、`ffprobe.exe`，gyan.dev essentials 构建，GPL）。
二进制不入库：CI 中由 `apps/desktop/scripts/fetch-ffmpeg.ps1` 下载并做 SHA256 校验。升级 FFmpeg 时同时修改脚本里的 `Version` 与 `Sha256`。

## 发版流程

1. 修改 `apps/desktop/package.json` 的 `version`（例如 `0.2.0`），提交并合入 `main`。
2. 打 tag 并推送：
   ```bash
   git tag v0.2.0
   git push origin v0.2.0
   ```
3. GitHub Actions（`.github/workflows/release.yml`）自动在 Windows 上：下载 FFmpeg → 安装依赖 → 类型检查 → 校验 tag 与版本号一致 → `pnpm dist:win` → 上传 Artifact；同时在 macOS 上打 dmg / zip（见下文「macOS」）。两个打包 job 结束后由 `release` job 统一创建 GitHub Release 并上传 exe / dmg / zip / `latest.yml` / `latest-mac.yml` / `*.blockmap`（mac 打包失败不阻塞 Windows 发版，Release 里只是缺 mac 产物）。
4. 不发版只想出包：Actions 页面手动运行 “Build installers (Windows / macOS)”，或 `gh workflow run release.yml --ref <分支>`，产物在该 run 的 Artifacts（`AI-Toolbox-win-x64`、`AI-Toolbox-mac`）里。

本地打包（Windows）：
```powershell
pwsh apps/desktop/scripts/fetch-ffmpeg.ps1
pnpm install
pnpm dist:win            # 产物在 apps/desktop/release/
```

### 关于 pnpm 与 electron-builder

- 根目录 `.npmrc` 设置 `node-linker=hoisted`：electron-builder 收集 `node_modules` 时对 pnpm 的符号链接布局支持不完整，扁平布局最稳。
- 工作区包（`@toolbox/agent`、`@toolbox/plugin-*`）是 TS 源码，由 electron-vite 打进 `out/main/index.js`，放在 `devDependencies`，不会进入 asar；运行时唯一的第三方依赖是 `electron-updater`。
- 新增 **运行时** 第三方依赖时放 `dependencies`（electron-vite 会 external 并由 electron-builder 拷入 asar）；新增工作区包时放 `devDependencies` 并加到 `electron.vite.config.ts` 的 `bundled` 列表。

## 自动更新

主进程 `apps/desktop/src/main/updater.ts` 接入 `electron-updater`，preload 暴露 `window.toolbox.update`：

| 方法 | 说明 |
| --- | --- |
| `status()` | 当前状态 |
| `check()` | 检查更新（启动 10 秒后也会自动静默检查一次） |
| `download()` | 有新版本时下载，进度通过 `onStatus` 推送 `{ state: 'downloading', percent, ... }` |
| `install()` | 下载完成后退出并安装、自动重启 |
| `onStatus(cb)` | 订阅状态：`checking / available / not-available / downloading / downloaded / error / disabled` |

前端 UI（设置页 / 弹窗）由前端负责接入。开发模式不检查更新（设置 `TOOLBOX_UPDATE_DEV=1` 可强制开启，需配合 `dev-app-update.yml`）。

### ⚠️ 私有仓库的更新令牌问题

当前仓库是 **私有** 的。`provider: github` + `private: true` 时，electron-updater 需要一个能读该仓库的 GitHub Token 才能访问 Release：

- 令牌只能打进安装包或让用户配置，任何拿到安装包的人都能解出令牌 → **不能用于正式分发**；
- GitHub API 对单令牌有速率限制，用户量一多就会失败。

因此 GitHub 私有 Release 只适合内部测试（运行时设置环境变量 `TOOLBOX_UPDATE_TOKEN=<只读 fine-grained token>`）。
**正式发布建议改用自建更新服务器 / 对象存储（generic provider）**，或把 Release 放到一个公开的 “发布专用” 仓库。

### 切换更新源

`apps/desktop/electron-builder.config.cjs` 通过环境变量选择 `publish` 配置（写入安装包内的 `resources/app-update.yml`）：

| `TOOLBOX_PUBLISH` | 说明 | 额外变量 |
| --- | --- | --- |
| `github`（默认） | GitHub Releases | `TOOLBOX_GH_OWNER`、`TOOLBOX_GH_REPO`、`TOOLBOX_GH_PRIVATE=false`（发布仓库公开时） |
| `generic` | 自建 HTTP 服务器 / OSS / COS / S3 / R2 + CDN | `TOOLBOX_UPDATE_URL`（必填）、`TOOLBOX_UPDATE_CHANNEL` |
| `none` | 不写更新配置 | — |

CI 中：手动触发时可在 `publish` 输入里选择；打 tag 时读取仓库 Variables 的 `TOOLBOX_PUBLISH` / `TOOLBOX_UPDATE_URL`（Settings → Secrets and variables → Actions → Variables）。

generic 配置示例（等价的 electron-builder 配置）：

```yaml
publish:
  provider: generic
  url: https://download.example.com/ai-toolbox/win/
  channel: latest
```

部署：把 `release/` 下的 `AI-Toolbox-Setup-x.y.z.exe`、`AI-Toolbox-Setup-x.y.z.exe.blockmap`、`latest.yml` 上传到该目录（**最后** 上传 `latest.yml`，避免客户端先读到新元数据而安装包还没传完）。
`latest.yml` 建议设置 `Cache-Control: no-cache`，安装包可长期缓存。例如阿里云 OSS：

```bash
ossutil cp release/AI-Toolbox-Setup-0.2.0.exe          oss://my-bucket/ai-toolbox/win/
ossutil cp release/AI-Toolbox-Setup-0.2.0.exe.blockmap oss://my-bucket/ai-toolbox/win/
ossutil cp release/latest.yml oss://my-bucket/ai-toolbox/win/ --meta Cache-Control:no-cache
```

已安装的客户端也可在运行时用 `TOOLBOX_UPDATE_URL` 临时改到其他 generic 源（便于灰度 / 测试）。

## 代码签名

未签名的 exe 在下载和首次运行时会被 Windows SmartScreen 拦截（“Windows 已保护你的电脑”），杀毒软件误报率也更高。

### 证书选择

| 类型 | 特点 |
| --- | --- |
| **EV 代码签名证书** | 需企业资质审核；自 2023 年起私钥必须存放在硬件（USB Token / HSM / 云签名服务）。历史上可立即获得 SmartScreen 信誉，但微软 2024 年起已取消 EV 的“即时信誉”特权，现在与 OV 一样需要积累 |
| **OV 代码签名证书** | 审核较简单、更便宜；同样要求私钥在硬件或云 HSM（如 DigiCert KeyLocker、SSL.com eSigner、Azure Trusted Signing） |
| **Azure Trusted Signing** | 微软托管签名服务，按月计费，适合 CI；需在 electron-builder 中配置 `win.azureSignOptions` |

**SmartScreen 信誉**：基于证书（发布者）和文件哈希累积。新证书前几周仍可能提示，随着下载量增加会消失。始终使用同一证书、同一发布者名称签名，避免频繁换证书。

### 在 CI 中配置签名（PFX 文件型证书 / 导出的证书）

1. 把 `.pfx` 转成 base64：`[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx")) | Set-Clipboard`
2. 仓库 Settings → Secrets and variables → Actions → **Secrets** 新增：
   - `CSC_LINK`：上一步的 base64 字符串（也可以是 https 下载链接）
   - `CSC_KEY_PASSWORD`：pfx 密码
3. 工作流已把这两个 Secret 传给 electron-builder；配置后自动对安装包、卸载程序和主程序签名，未配置时跳过签名。

硬件 Token / 云 HSM 的证书无法导出 pfx：使用厂商提供的签名工具，通过 `win.signtoolOptions.sign` 指定自定义签名脚本（或 `win.azureSignOptions` 使用 Azure Trusted Signing），密钥信息同样放在 Actions Secrets。

签名后可用 `Get-AuthenticodeSignature .\AI-Toolbox-Setup-x.y.z.exe` 验证。

## macOS

### 产物

| 文件 | 说明 |
| --- | --- |
| `AI-Toolbox-x.y.z-arm64.dmg` / `AI-Toolbox-x.y.z-x64.dmg` | 安装镜像（Apple Silicon / Intel），拖到「应用程序」即可 |
| `AI-Toolbox-x.y.z-arm64.zip` / `AI-Toolbox-x.y.z-x64.zip` | electron-updater 在 mac 上用 zip 更新，必须和 dmg 一起上传 |
| `latest-mac.yml`、`*.blockmap` | mac 的更新元数据（同时列出两个架构）与块表；与 Windows 的 `latest.yml` 文件名不同，可放在同一个更新目录 |

安装包内置对应架构的 FFmpeg（`AI 工具箱.app/Contents/Resources/bin/ffmpeg`、`ffprobe`）：来自 [Martin Riedl 的 FFmpeg 构建服务器](https://ffmpeg.martin-riedl.de/) 的 macOS 静态构建（GPL v3，除系统库外无动态依赖，含 libass / freetype / fontconfig，可烧录字幕），版本与 Windows 一致。
`apps/desktop/scripts/fetch-ffmpeg-mac.sh` 下载到 `resources/bin/darwin-arm64/`、`darwin-x64/` 并做 SHA256 校验，`electron-builder.config.cjs` 的 `mac.extraResources` 按 `${arch}` 取对应目录。升级时同时修改脚本里的 `BUILD_*` 与 `SHA256_*`（取值方式见脚本开头注释）。

### 本地打包（需要在 Mac 上）

```bash
bash apps/desktop/scripts/fetch-ffmpeg-mac.sh all   # arm64 + x64；只打本机架构可省略参数
pnpm install
pnpm dist:mac                                        # dmg + zip，arm64 与 x64，产物在 apps/desktop/release/
pnpm --filter @toolbox/desktop dist:mac:dir          # 只出 .app 目录（本机架构），调试用
```

只打一个架构：`cd apps/desktop && pnpm exec electron-builder --config electron-builder.config.cjs --mac --arm64 --publish never`（先 `pnpm build`）。

### 未签名包的首次打开

没有配置证书时打出的是 **未签名** 包（只做了 ad-hoc 签名，Apple Silicon 要求可执行文件至少有 ad-hoc 签名）。从网上下载后 Gatekeeper 会拦截（“无法打开，因为无法验证开发者” 或 “已损坏，无法打开”）：

- 拖到「应用程序」后，在 Finder 里 **右键 → 打开**，再点「打开」（macOS 15 起需到「系统设置 → 隐私与安全性」底部点「仍要打开」）；
- 或在终端移除隔离属性（提示“已损坏”时用这个）：
  ```bash
  xattr -dr com.apple.quarantine "/Applications/AI 工具箱.app"
  ```

**未签名时 mac 上自动更新不可用**：electron-updater 在 macOS 上要求新旧版本都经过同一个 Developer ID 签名，否则下载后安装会失败。未签名版本请手动下载新的 dmg 覆盖安装。

### 可选：签名与公证

需要 Apple Developer Program 账号和 **Developer ID Application** 证书。全部是可选项：未配置时 CI 正常出未签名包，不报错。

| Secret | 说明 |
| --- | --- |
| `MAC_CSC_LINK` | 导出的 Developer ID Application 证书（含私钥）`.p12` 的 base64（`base64 -i cert.p12 \| pbcopy`），或 https 下载链接 |
| `MAC_CSC_KEY_PASSWORD` | `.p12` 的密码 |
| `APPLE_ID` | 公证用的 Apple ID |
| `APPLE_APP_SPECIFIC_PASSWORD` | 该 Apple ID 的 App 专用密码（appleid.apple.com 生成） |
| `APPLE_TEAM_ID` | 团队 ID（10 位） |

- mac 证书用单独的 `MAC_CSC_*`，不复用 Windows 的 `CSC_LINK`（两者证书不通用）；工作流把它们映射成 electron-builder 识别的 `CSC_LINK` / `CSC_KEY_PASSWORD`。
- `electron-builder.config.cjs` 检测到 `CSC_LINK`（或本地钥匙串用的 `CSC_NAME`）时才开启正式签名与 hardened runtime（entitlements 见 `build/entitlements.mac.plist`），签名后再看是否配置了公证变量：配置了 `APPLE_ID` 三件套（或 `APPLE_API_KEY` / `APPLE_API_KEY_ID` / `APPLE_API_ISSUER`）就自动公证，未配置只签名不公证。
- 本地签名：证书装在钥匙串后 `CSC_NAME="Developer ID Application: 名称 (TEAMID)" pnpm dist:mac`，公证变量同上用环境变量传入。
- 验证：`codesign -dv --verbose=4 "/Applications/AI 工具箱.app"`、`spctl -a -vvv "/Applications/AI 工具箱.app"`（公证通过显示 `source=Notarized Developer ID`）。

### 尚需真机验证

Linux 上只能验证配置能加载、`--mac --dir` 能组出 .app 目录结构；以下需要在 Mac 上确认：获客独立抖音窗口 / 悬浮面板的层级与位置、剪辑导出（中文路径、PingFang SC 字幕字体）、原生 vibrancy 毛玻璃。高级 Agent（dsh）运行时目前只有 Windows 版（`dist:win:dsh`），mac 包不内置。

## 发版前阻塞项（自定义动效层）

发版前阻塞项：自定义层须在装有 Electron 的机器上跑通 custom-e2e.test.ts 与手动检查清单（见 docs/AGENT-DRIVEN-CREATION.md 修订节）；未通过前打包版默认关闭，不得改默认。

