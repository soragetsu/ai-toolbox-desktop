@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "NODE=node"
if exist "bin\node.exe" set "NODE=bin\node.exe"
echo 试渲：12–20 秒，540p60，用来确认显卡 / 编码器能用、估算整片耗时
"%NODE%" promo\v3\render.js --res 540p --fps 60 --from 12 --to 20 --outdir "%~dp0成片" --out "%~dp0成片\test-12-20s-540p60.mp4"
"%NODE%" promo\v3\render.js --res 2k --stills 17.5,40,58 --outdir "%~dp0成片\2K抽帧"
echo.
pause
