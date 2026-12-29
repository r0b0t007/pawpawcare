@echo off
SETLOCAL
node "%~dp0tools\claude-review.mjs" %*
EXIT /B %ERRORLEVEL%
