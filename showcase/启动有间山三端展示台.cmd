@echo off
chcp 65001 >nul
title 有间山 · 三端同屏联动展示台 (端口 8188)
cd /d "%~dp0"
echo [1/2] 检查并释放本地 8188 端口旧进程...
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 8188 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"
echo [2/2] 启动有间山三端同屏联动服务并打开浏览器...
node server.cjs --open
pause
