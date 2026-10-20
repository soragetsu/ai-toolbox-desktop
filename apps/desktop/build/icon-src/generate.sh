#!/usr/bin/env bash
# 由 SVG 源文件生成图标与 NSIS 安装器位图（需要 chromium + ImageMagick 7）
# 用法：bash apps/desktop/build/icon-src/generate.sh
set -euo pipefail
cd "$(dirname "$0")"
OUT=..
TMP=$(mktemp -d)
render() { # svg w h out.png
  local f; f=$(realpath "$1")
  printf '<html><body style="margin:0;background:transparent"><img src="file://%s" width="%s" height="%s" style="display:block"></body></html>' "$f" "$2" "$3" > "$TMP/r.html"
  chromium --headless --no-sandbox --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
    --default-background-color=00000000 --window-size="$2,$3" --screenshot="$4" "file://$TMP/r.html" >/dev/null 2>&1
}
for s in 256 128 64 48; do render icon.svg $s $s "$TMP/$s.png"; done
for s in 32 16; do render icon-small.svg $s $s "$TMP/$s.png"; done
render icon.svg 512 512 "$OUT/icon.png"
magick "$TMP/256.png" "$TMP/128.png" "$TMP/64.png" "$TMP/48.png" "$TMP/32.png" "$TMP/16.png" "$OUT/icon.ico"
# NSIS 只接受 24 位 BMP
render installerSidebar.svg 164 314 "$TMP/side.png"
magick "$TMP/side.png" -background '#07070d' -flatten -alpha off -type TrueColor BMP3:"$OUT/installerSidebar.bmp"
render installerHeader.svg 150 57 "$TMP/head.png"
magick "$TMP/head.png" -background '#07070d' -flatten -alpha off -type TrueColor BMP3:"$OUT/installerHeader.bmp"
rm -rf "$TMP"
magick identify "$OUT/icon.ico" "$OUT/icon.png" "$OUT/installerSidebar.bmp" "$OUT/installerHeader.bmp"
