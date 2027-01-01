@echo off
rem graft - CLI launcher shipped with GraphCraft (Windows).
rem Runs the bundled self-contained CLI through GraphCraft's Electron runtime (no system Node.js needed).
setlocal
set "ELECTRON_RUN_AS_NODE=1"
set "GRAFT_CLI=%~dp0graphcraft.mjs"
for %%I in ("%~dp0..\..\GraphCraft.exe") do set "GRAFT_APP=%%~fI"
if not exist "%GRAFT_APP%" (
  echo graft: cannot find GraphCraft.exe at "%GRAFT_APP%" 1>&2
  exit /b 127
)
if not exist "%GRAFT_CLI%" (
  echo graft: cannot find the bundled CLI at "%GRAFT_CLI%" 1>&2
  exit /b 127
)
"%GRAFT_APP%" "%GRAFT_CLI%" %*
exit /b %ERRORLEVEL%
