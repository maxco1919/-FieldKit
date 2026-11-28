@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo   荒野手册 FieldKit · 本地服务
echo   ----------------------------------------
echo   电脑访问 : http://localhost:8321
echo   本机 IP  : 见下方（手机连同一 Wi-Fi 可试）
echo   关闭本窗口即停止服务
echo.
echo   注意：手机会被浏览器判定为"非安全连接"，
echo   定位和罗盘可能不可用。要在手机上完整使用，
echo   请访问部署后的 https 地址。
echo.
start "" /b cmd /c "timeout /t 2 >nul & start http://localhost:8321/index.html"
python -m http.server 8321
pause
