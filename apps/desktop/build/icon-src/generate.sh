#!/usr/bin/env bash
# 由 SVG 源文件生成图标与 NSIS 安装器位图（需要 chromium + ImageMagick 7）
# 用法：bash apps/desktop/build/icon-src/generate.sh（chromium 不在 PATH 时用 CHROME=/path/to/chrome 指定）
# 图形源文件为 mark.svg（只含风车图形，currentColor）；改图形时同步替换 icon*.svg / installer*.svg 里内联的 path
set -euo pipefail
cd "$(dirname "$0")"
OUT=..
TMP=$(mktemp -d)
CHROME=${CHROME:-chromium}
render() { # svg w h out.png
  local f; f=$(realpath "$1")
  printf '<html><body style="margin:0;background:transparent"><img src="file://%s" width="%s" height="%s" style="display:block"></body></html>' "$f" "$2" "$3" > "$TMP/r.html"
  "$CHROME" --headless=old --no-sandbox --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
    --default-background-color=00000000 --window-size="$2,$3" --screenshot="$4" "file://$TMP/r.html" >/dev/null 2>&1
}
for s in 256 128 64 48; do render icon.svg $s $s "$TMP/$s.png"; done
for s in 32 24 16; do render icon-small.svg $s $s "$TMP/$s.png"; done
render icon.svg 1024 1024 "$OUT/icon.png"
magick "$TMP/256.png" "$TMP/128.png" "$TMP/64.png" "$TMP/48.png" "$TMP/32.png" "$TMP/24.png" "$TMP/16.png" "$OUT/icon.ico"
# NSIS 只接受 24 位 BMP
render installerSidebar.svg 164 314 "$TMP/side.png"
magick "$TMP/side.png" -background '#18181B' -flatten -alpha off -type TrueColor BMP3:"$OUT/installerSidebar.bmp"
render installerHeader.svg 150 57 "$TMP/head.png"
magick "$TMP/head.png" -background '#18181B' -flatten -alpha off -type TrueColor BMP3:"$OUT/installerHeader.bmp"
rm -rf "$TMP"
magick identify "$OUT/icon.ico" "$OUT/icon.png" "$OUT/installerSidebar.bmp" "$OUT/installerHeader.bmp"
