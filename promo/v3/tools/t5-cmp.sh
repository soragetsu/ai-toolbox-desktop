#!/usr/bin/env bash
# T5 自查：参考片与本片同时间点左右拼图（左参考、右本片）。用法：tools/t5-cmp.sh out/T5/compare-x.jpg 30.5,33.0 [scale]
set -e
cd "$(dirname "$0")/.."
OUT=$1; TS=$2; SC=${3:-0.5}
W=/data/t5tmp/cmp; rm -rf $W; mkdir -p $W
node render.js --stills "$TS" --outdir $W --scale $SC --n 2000 >/dev/null
rows=()
for t in ${TS//,/ }; do
  f=$(printf '%.2f' $t)
  ffmpeg -v error -y -ss $t -i ref/reference.mp4 -frames:v 1 -vf scale=800:450 $W/ref-$f.png
  magick $W/ref-$f.png -fill '#c00' -pointsize 14 -annotate +6+16 "ref ${t}s" $W/a-$f.png
  magick $W/still-$f.png -resize 800x450 -fill '#c00' -pointsize 14 -annotate +6+16 "T5 ${t}s" $W/b-$f.png
  magick $W/a-$f.png $W/b-$f.png +append -bordercolor white -border 0x4 $W/row-$f.png
  rows+=($W/row-$f.png)
done
magick "${rows[@]}" -append -quality 90 "$OUT"
echo "$OUT"
