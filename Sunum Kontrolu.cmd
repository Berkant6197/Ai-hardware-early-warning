@echo off
setlocal
cd /d "%~dp0"
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/check-demo.mjs
if errorlevel 1 echo Uygulamanin acik oldugunu kontrol edin.
pause
