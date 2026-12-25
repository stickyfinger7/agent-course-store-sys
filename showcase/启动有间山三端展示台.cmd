@echo off
chcp 65001 >nul
title 有间山 · 三端同屏联动展示台 (端口 8188)
cd /d "%~dp0"
echo 正在启动有间山三端同屏联动展示台...
node server.cjs --open
pause
