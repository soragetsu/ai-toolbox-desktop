#!/usr/bin/env bash
# macOS / Linux：bash render.sh [--res 2k|1080p|4k] [其他参数]
cd "$(dirname "$0")"
node promo/v3/render.js --res 2k --fps 60 --outdir "$(pwd)/成片" "$@"
