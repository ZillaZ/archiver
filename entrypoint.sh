#!/bin/bash
set -e

if [ -d downloads ] && [ "$(find downloads -name '*.mp4' -o -name '*.webm' -o -name '*.mov' 2>/dev/null | head -1)" ]; then
    echo "Generating thumbnails for existing videos..."
    find downloads -type f \( -name '*.mp4' -o -name '*.webm' -o -name '*.mov' \) | while read -r video; do
        thumb="${video%.*}_thumb.jpg"
        [ -f "$thumb" ] && continue
        ffmpeg -i "$video" -ss 00:00:02 -vframes 1 -s 320x240 -q:v 5 -y "$thumb" 2>/dev/null
    done
fi

node index.js &
SERVER_PID=$!

while true; do
    sleep $((300 + RANDOM % 120))
    node downloader.js
done