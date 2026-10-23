#!/bin/sh
# 左：Helabogen 静帧；右：参考片同类镜头（ffmpeg 抽帧、放大到 1080p）。输出 out/stills/compare_*.jpg
set -e
cd "$(dirname "$0")/.."
O=out/stills; T=$(mktemp -d); F=../fonts/NotoSansSC.ttf
pair() { # still 参考秒 名称
  ffmpeg -loglevel error -y -ss "$2" -i ref/reference.mp4 -frames:v 1 -vf scale=1920:1080:flags=lanczos -q:v 2 "$T/r.jpg"
  magick "$O/$1_1920x1080.jpg" -gravity northwest -font "$F" -pointsize 26 -fill '#B8432B' -annotate +28+22 'Helabogen' "$T/a.jpg"
  magick "$T/r.jpg" -gravity northwest -font "$F" -pointsize 26 -fill '#888' -annotate +28+22 "参考 ${2}s" "$T/b.jpg"
  magick "$T/a.jpg" "$T/b.jpg" -background '#222' -splice 0x0 +append -resize 3000x "$O/compare_$3.jpg"
  magick "$O/compare_$3.jpg" -quality 90 "$O/compare_$3.jpg"
}
pair still1_home 18.5 1_home
pair still2a_prompt 24.2 2a_prompt
pair still2b_result 25.5 2b_result
pair still3_team 62.5 3_team
rm -rf "$T"
