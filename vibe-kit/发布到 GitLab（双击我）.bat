@echo off
cd /d "%~dp0"
if not exist "%~dp0publish.js" (
  echo 找不到 publish.js：多半是在压缩包里直接双击了。先把整个压缩包解压到一个文件夹，再双击解压出来的这个文件。
  pause
  exit /b 1
)
if not exist "%~dp0kit\hooks" (
  echo 安装包不完整，缺 kit 目录：先把整个压缩包解压出来，再双击解压出来的这个文件。
  pause
  exit /b 1
)
rem 用哪个 Node：装好的自带那份；没有就从包里解一份到临时目录；解不出来再用电脑上装的
set "VKNODE="
set "VKZIP="
set "VKOUT="
for /d %%d in ("%USERPROFILE%\.claude\vibe-kit\node\v*") do if exist "%%d\node.exe" set "VKNODE=%%d\node.exe"
if defined VKNODE "%VKNODE%" -v >nul 2>nul || set "VKNODE="
if not defined VKNODE call :unpack
if not defined VKNODE (
  node -v >nul 2>nul
  if errorlevel 1 (
    echo 包里自带的 Node 解不出来，电脑上也没装 Node，发布不了。
    echo 多半是压缩包没解压完整，或者被杀毒、加密软件拦了：重新解压一次，让它放行这个文件夹，再双击。
    pause
    exit /b 1
  )
  set "VKNODE=node"
)
git --version >nul 2>nul
if errorlevel 1 (
  echo 没找到 git。发布要用 git，先装上，或者把它加进 PATH。
  pause
  exit /b 1
)
echo 这个脚本只给维护套件的人用。
echo 它先在这台电脑上装一遍，再把安装包发布到团队的 GitLab 仓库，同事的电脑会跟着自动更新。
echo 不想发布，现在直接关掉这个窗口。
echo.
pause
"%VKNODE%" "%~dp0publish.js" %*
if defined VKOUT rmdir /s /q "%VKOUT%" >nul 2>nul
echo.
pause
exit /b

:unpack
for %%z in ("%~dp0kit\node\node-v*-win-x64.zip") do set "VKZIP=%%~fz"
if not defined VKZIP exit /b
set "VKOUT=%TEMP%\vibe-kit-node-%RANDOM%"
mkdir "%VKOUT%" >nul 2>nul
echo 先解开包里自带的 Node，要几秒……
"%SystemRoot%\System32\tar.exe" -xf "%VKZIP%" -C "%VKOUT%" --strip-components=1 */node.exe >nul 2>nul
if not exist "%VKOUT%\node.exe" powershell -NoProfile -NonInteractive -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[IO.Compression.ZipFile]::OpenRead($env:VKZIP); $e=@($z.Entries | Where-Object { $_.Name -eq 'node.exe' })[0]; [IO.Compression.ZipFileExtensions]::ExtractToFile($e, (Join-Path $env:VKOUT 'node.exe'), $true); $z.Dispose()" >nul 2>nul
"%VKOUT%\node.exe" -v >nul 2>nul && set "VKNODE=%VKOUT%\node.exe"
exit /b
