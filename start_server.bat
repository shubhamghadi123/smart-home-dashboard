@echo off
setlocal

set "VENV_PY=%~dp0.venv\Scripts\python.exe"
if exist "%VENV_PY%" (
    "%VENV_PY%" "%~dp0server.py"
) else (
    python -c "import sys; sys.exit(sys.version_info.major != 3)" >nul 2>&1
    if errorlevel 1 (
        py -3 "%~dp0server.py"
    ) else (
        python "%~dp0server.py"
    )
)

set "server_exit=%errorlevel%"
if not "%server_exit%"=="0" pause
exit /b %server_exit%
