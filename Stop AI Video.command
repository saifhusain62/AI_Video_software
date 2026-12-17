#!/bin/bash
# Stops any running AI video generation (use it if your Mac becomes slow while a clip is generating).
pkill -f mlx_wan22_generate.py 2>/dev/null && echo "Stopped the running video generation." || echo "No video generation was running."
pkill -f wan_encode.py 2>/dev/null
sleep 1
