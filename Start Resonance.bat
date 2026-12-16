@echo off
title RESONANCE
cd /d "%~dp0"
where py >nul 2>nul && (py -3 server.py %* & goto :eof)
where python >nul 2>nul && (python server.py %* & goto :eof)
echo Python 3 is required: https://www.python.org/downloads/  (tick "Add to PATH")
pause
