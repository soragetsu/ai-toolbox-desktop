@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "NODE=node"
if exist "bin\node.exe" set "NODE=bin\node.exe"
echo Helabogen 宣传片 v3 —— 渲染 4K60（3840x2160 @ 60fps，很慢）
echo 输出到 成片\ 文件夹；中途关掉窗口后再双击可从断点继续。
"%NODE%" promo\v3\render.js --res 4k --fps 60 --outdir "%~dp0成片" %*
echo.
pause
