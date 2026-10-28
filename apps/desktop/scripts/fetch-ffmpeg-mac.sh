#!/usr/bin/env bash
# 下载并校验 macOS 版 FFmpeg 静态构建（Martin Riedl 构建服务器，https://ffmpeg.martin-riedl.de/ ，GPL），
# 解压 ffmpeg / ffprobe 到 resources/bin/darwin-<arch>/（electron-builder 的 mac.extraResources 按架构取用）
#
# 用法：bash apps/desktop/scripts/fetch-ffmpeg-mac.sh [arm64|x64|all]   （默认当前机器架构）
#
# 升级版本时：同时修改下面的 BUILD_* 与 SHA256_*。
#   构建列表：https://ffmpeg.martin-riedl.de/info/history/macos/arm64/release（amd64 同理）
#   校验值：  https://ffmpeg.martin-riedl.de/download/macos/<arm64|amd64>/<build>/ffmpeg.zip.sha256（ffprobe 同理）
# 临时换版本可用环境变量覆盖，例如：
#   FFMPEG_MAC_BUILD_ARM64=<build> FFMPEG_MAC_SHA256_ARM64_FFMPEG=<hash> FFMPEG_MAC_SHA256_ARM64_FFPROBE=<hash>
# 校验值设为 print 时只打印实际 sha256 并跳过校验（仅用于取新版本的校验值，不要在 CI 中使用）。
set -euo pipefail

VERSION='9.0.2'
BUILD_ARM64="${FFMPEG_MAC_BUILD_ARM64:-1789931890_9.0.2}"
BUILD_X64="${FFMPEG_MAC_BUILD_X64:-1789931006_9.0.2}"
SHA256_ARM64_FFMPEG="${FFMPEG_MAC_SHA256_ARM64_FFMPEG:-c8ed4c4e6978a03c485edbfe4e0a5dc2380f8a30bba5150531b31b094492d924}"
SHA256_ARM64_FFPROBE="${FFMPEG_MAC_SHA256_ARM64_FFPROBE:-fcbe839537485eaee7a7a8bc5cbc0f90d53617e80943e8a5b2e31cb851197ea6}"
SHA256_X64_FFMPEG="${FFMPEG_MAC_SHA256_X64_FFMPEG:-7c6b4125b191cbf773832dc51f424cf2b6bb7da43007d1e066f95909e47cacd4}"
SHA256_X64_FFPROBE="${FFMPEG_MAC_SHA256_X64_FFPROBE:-2322438ed2f6319a691291b247d09c69dcaa3a982460d1f269a7e1af335cfdfd}"

BIN_ROOT="$(cd "$(dirname "$0")/.." && pwd)/resources/bin"

sha256() { if command -v shasum >/dev/null; then shasum -a 256 "$1" | cut -d' ' -f1; else sha256sum "$1" | cut -d' ' -f1; fi; }

fetch_arch() { # arm64 | x64
  local arch=$1 remote build dir tmp
  case $arch in
    arm64) remote=arm64; build=$BUILD_ARM64 ;;
    x64) remote=amd64; build=$BUILD_X64 ;;
    *) echo "未知架构：$arch（应为 arm64 / x64 / all）" >&2; exit 1 ;;
  esac
  dir="$BIN_ROOT/darwin-$arch"
  if [[ -x "$dir/ffmpeg" && -x "$dir/ffprobe" ]]; then
    echo "darwin-$arch：ffmpeg 已存在，跳过下载"
    return
  fi
  mkdir -p "$dir"
  tmp=$(mktemp -d)
  for tool in ffmpeg ffprobe; do
    local var="SHA256_$(echo "$arch" | tr '[:lower:]' '[:upper:]')_$(echo "$tool" | tr '[:lower:]' '[:upper:]')"
    local expected=${!var}
    local url="https://ffmpeg.martin-riedl.de/download/macos/$remote/$build/$tool.zip"
    echo "下载 $url"
    # 该站点偶尔在传输中途断开（CI 上实测 curl: (92) HTTP/2 stream ... INTERNAL_ERROR，7 分钟后失败）：
    # 强制 HTTP/1.1 + 内层重试 + 外层 3 次重下，避免一次抖动毁掉整轮打包
    local attempt
    for attempt in 1 2 3; do
      if curl -fsSL --http1.1 --retry 3 --retry-delay 5 --retry-all-errors \
        --connect-timeout 30 --speed-limit 1024 --speed-time 60 \
        -o "$tmp/$tool.zip" "$url"; then
        break
      fi
      echo "下载失败（第 $attempt/3 次，$tool $arch）" >&2
      rm -f "$tmp/$tool.zip"
      if [[ $attempt == 3 ]]; then rm -rf "$tmp"; exit 1; fi
      sleep 10
    done
    local actual; actual=$(sha256 "$tmp/$tool.zip")
    if [[ $expected == print ]]; then
      echo "⚠ 未校验：$tool.zip（$arch）实际 SHA256 = $actual"
    elif [[ $actual != "$expected" ]]; then
      echo "SHA256 校验失败（$tool, $arch）：期望 $expected，实际 $actual" >&2
      rm -rf "$tmp"; exit 1
    else
      echo "SHA256 校验通过：$actual"
    fi
    unzip -o -q "$tmp/$tool.zip" "$tool" -d "$dir"
    chmod +x "$dir/$tool"
  done
  rm -rf "$tmp"
  # GPL 许可要求随附许可证说明（该构建的 zip 内不含 LICENSE 文件）
  cat > "$dir/FFMPEG-LICENSE.txt" <<EOF
FFmpeg $VERSION static build for macOS ($arch) by Martin Riedl: https://ffmpeg.martin-riedl.de/
Build: $build
Configured with --enable-gpl --enable-version3: licensed under the GNU General Public License v3 or later.
License text: https://www.gnu.org/licenses/gpl-3.0.txt
FFmpeg source code: https://ffmpeg.org/download.html
EOF
  # 交叉架构（如 arm64 机器上的 x64 无 Rosetta）可能无法执行，只作提示
  "$dir/ffmpeg" -hide_banner -version 2>/dev/null | head -n 1 || echo "darwin-$arch：当前机器无法直接运行该架构的 ffmpeg（跳过版本检查）"
  ls -l "$dir"
}

target=${1:-$(uname -m)}
case $target in
  all) fetch_arch arm64; fetch_arch x64 ;;
  arm64|aarch64) fetch_arch arm64 ;;
  x64|x86_64|amd64) fetch_arch x64 ;;
  *) echo "用法：$0 [arm64|x64|all]" >&2; exit 1 ;;
esac
