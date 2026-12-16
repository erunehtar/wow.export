@echo off
setlocal
set "WOW_EXPORT_CLI_SCRIPT=%~dp0wow.export-cli.js"

where node >nul 2>nul
if errorlevel 1 (
	echo wow.export-cli needs Node.js 22.13 or newer, which was not found. Get it from https://nodejs.org/ 1>&2
	set "WOW_EXPORT_CLI_CODE=1"
	goto done
)

if not exist "%~dp0node_modules\@inquirer\core" (
	echo Dependencies are missing. Run "npm install" in "%~dp0" first. 1>&2
	set "WOW_EXPORT_CLI_CODE=1"
	goto done
)

node "%WOW_EXPORT_CLI_SCRIPT%" %*
set "WOW_EXPORT_CLI_CODE=%ERRORLEVEL%"

:done
rem Keep the window of a double-click readable; with arguments, never wait.
if "%~1"=="" pause
exit /b %WOW_EXPORT_CLI_CODE%
