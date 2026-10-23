#!/bin/bash
# T4 对比图：左参考、右 v3，同一时间点。用法：tools/t4-cmp.sh 输出前缀 t1,t2,...（每张 5 行）
set -e
cd "$(dirname "$0")/.."
PFX=$1; TS=$2; TMP=$(mktemp -d)
NODE_PATH=/vercel/sandbox/node_modules node render.js --stills "$TS" --outdir "$TMP" --scale 0.5 >/dev/null 2>&1
i=0; rows=()
for t in ${TS//,/ }; do
  f=$(printf "%s/still-%.2f.png" "$TMP" "$t")
  ffmpeg -v error -y -ss "$t" -i ref/reference.mp4 -frames:v 1 -vf scale=960:540 "$TMP/r.png"
  magick "$TMP/r.png" "$f" +append -gravity northwest -fill '#000a' -pointsize 22 -annotate +8+6 "ref $t" -gravity northeast -annotate +8+6 "v3 $t" "$TMP/row$i.png"
  rows+=("$TMP/row$i.png"); i=$((i+1))
done
n=0; for ((k=0; k<${#rows[@]}; k+=5)); do magick "${rows[@]:k:5}" -append -quality 90 "${PFX}-$n.jpg"; n=$((n+1)); done
rm -rf "$TMP"
