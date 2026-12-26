@echo off
setlocal
cd /d "%~dp0"
title DQueue Web
if not exist "client\dist\index.html" (
    echo Primero compila la web siguiendo docs\ESCRITORIO.md.
    pause
    exit /b 1
)
if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" -m scripts.web
) else (
    uv run --locked python -m scripts.web
)
if errorlevel 1 (
    pause
    exit /b 1
)
