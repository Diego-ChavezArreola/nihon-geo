#!/usr/bin/env bash
# Builds the map TopoJSON files from MLIT 国土数値情報 行政区域データ (N03, 2026-01-01).
# Usage: scripts/build-map.sh <dir with extracted N03-20260101_XX.shp files> <work dir>
# Download: https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2026.html
set -euo pipefail
SRC="$1"; WORK="$2"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MS="node --max-old-space-size=12000 $ROOT/node_modules/mapshaper/bin/mapshaper"
OUT="$ROOT/public/data"
# Lambert conformal conic tuned for the Japanese archipelago (keep in sync with landmarks build).
PROJ="+proj=lcc +lat_1=30 +lat_2=42 +lat_0=36 +lon_0=137 +datum=WGS84 +units=m +no_defs"
mkdir -p "$WORK" "$OUT/detail"

# 1) merge prefectures (skip Hokkaido's extra *_subprefectures layer) and dissolve island pieces by code
FILES=$(ls "$SRC"/N03-20260101_??.shp)
$MS -i combine-files $FILES encoding=utf8 -merge-layers force \
  -rename-fields pref=N03_001,sub=N03_002,gun=N03_003,city=N03_004,ward=N03_005,code=N03_007 \
  -dissolve code copy-fields=pref,sub,gun,city,ward \
  -proj "$PROJ" \
  -o "$WORK/muni_proj.shp" -o "$WORK/muni_attrs.csv"

# 2) national base layer (overview LOD, ~100 m tolerance)
$MS -i "$WORK/muni_proj.shp" encoding=utf8 \
  -filter-islands min-area=0.08km2 -simplify interval=100 keep-shapes \
  -filter-fields code -rename-layers m \
  -o "$OUT/base.json" format=topojson id-field=code quantization=400000

# 2b) overview layer for whole-country views (~800 m tolerance, same islands as base, ~4.5× fewer points)
$MS -i "$WORK/muni_proj.shp" encoding=utf8 \
  -filter-islands min-area=0.08km2 -simplify interval=800 keep-shapes \
  -filter-fields code -rename-layers m \
  -o "$OUT/coarse.json" format=topojson id-field=code quantization=100000

# 3) per-prefecture detail layer (zoomed LOD, ~15 m tolerance). Simplified before splitting so
#    shared borders between neighbouring prefecture files line up exactly.
$MS -i "$WORK/muni_proj.shp" encoding=utf8 \
  -filter-islands min-area=0.005km2 -simplify interval=15 keep-shapes \
  -each 'p=code.slice(0,2)' -split p -filter-fields code \
  -o "$OUT/detail/" format=topojson singles id-field=code quantization=1000000
