@echo off
setlocal
chcp 65001 >nul
title ComfyUI
cd /d F:\ComfyUI-aki-v3 || exit /b 1
"python\python.exe" -s -B -X utf8 ComfyUI\main.py --listen 127.0.0.1 --port 8188 --enable-cors-header=http://127.0.0.1:8199 --disable-dynamic-vram
exit /b %errorlevel%
