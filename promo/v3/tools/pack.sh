#!/usr/bin/env bash
# 打本地渲染包：bash tools/pack.sh [输出目录，默认 /data/dist]
# 需要先有 scenes/t5/frames（bash tools/t5-frames.sh），以及 Windows 版 ffmpeg / node（放在 $DL，默认 /data/dl：
#   ffmpeg-win32-x64.gz  ← github.com/eugeneware/ffmpeg-static/releases/download/b6.0/ffmpeg-win32-x64.gz
#   node-win.zip         ← nodejs.org/dist/v20.18.0/node-v20.18.0-win-x64.zip）
set -e
cd "$(dirname "$0")/.."
V3=$(pwd); P=$(cd .. && pwd)
OUT=${1:-/data/dist}; DL=${DL:-/data/dl}
NAME=Helabogen-promo-v3-render
R=$OUT/$NAME
[ -f scenes/t5/frames/atlas/0120.jpg ] || { echo '缺 T5 帧序列：先 bash tools/t5-frames.sh'; exit 1; }
rm -rf "$R"; mkdir -p "$R/promo/v3/ref" "$R/promo/v2" "$R/bin" "$R/成片"
cp -r "$P/fonts" "$R/promo/fonts"
tar -C "$P/v2" --exclude 'assets/V1.mp4' --exclude 'assets/V2' --exclude 'assets/clips' --exclude 'assets/_*' -cf - assets | tar -C "$R/promo/v2" -xf -
tar -C "$V3" --exclude './node_modules' --exclude './out' --exclude './ref' --exclude './pack' --exclude './tools' --exclude './package-lock.json' -cf - . | tar -C "$R/promo/v3" -xf -
cp ref/music.m4a "$R/promo/v3/ref/"
cat > "$R/promo/v3/package.json" <<'J'
{ "name": "helabogen-promo-v3-render", "private": true, "version": "3.0.0",
  "dependencies": { "three": "0.160.0", "playwright-core": "1.48.2" } }
J
(cd "$R/promo/v3" && npm install --omit=optional --no-audit --no-fund --loglevel=error >/dev/null)
cp pack/*.bat pack/render.sh "$R/"; cp pack/README.md "$R/README.md"
gunzip -c "$DL/ffmpeg-win32-x64.gz" > "$R/bin/ffmpeg.exe"
unzip -q -j -o "$DL/node-win.zip" '*/node.exe' -d "$R/bin"
(cd "$OUT" && rm -f "$NAME.zip" && zip -q -r -0 "$NAME.zip" "$NAME")
du -sh "$R" "$OUT/$NAME.zip"
