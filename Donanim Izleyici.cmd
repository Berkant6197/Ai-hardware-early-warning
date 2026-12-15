@echo off
start "" powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "%~dp0scripts\open-dashboard.ps1"
