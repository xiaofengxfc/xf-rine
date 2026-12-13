@echo off
rem ===============================================================
rem  xf-rine 一键启动
rem    start.bat        开发模式：前端热更新，后端改文件自动重启
rem    start.bat prod   生产模式：打包前端后由后端统一托管
rem
rem  这里直接用 node 调 tsx / vite / concurrently，不走 pnpm 脚本：
rem  pnpm 9 在 Windows 上会把脚本参数里的引号吃掉，root 的 pnpm dev 因此跑不起来。
rem
rem  **这个文件必须存成 GBK，且不要在里面写 chcp。**
rem  cmd 是按字节偏移边读边解析批处理的：中途执行 chcp 会把后面的行读错位，
rem  剩下的 echo / pause 被当成命令名去执行 —— 窗口一闪就关、什么都不留（实测过）。
rem  DSH 桌面版的 node.cmd 里正有一句 @chcp 65001，所以下面只认真正的 node.exe，
rem  不再让 node.cmd 参与 —— 那层包装还顺带把 concurrently 的参数带歪（见下面那段）。
rem ===============================================================
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title xf-rine

if not exist "package.json" (
  echo [X] 当前目录不是项目根目录，找不到 package.json。
  pause
  exit /b 1
)

rem ---- 找真正的 node.exe，并把它排到 PATH 最前面 ----
rem 为什么不能将就用 PATH 里的 node：这台机器上 PATH 里的 node 是 DSH 桌面版的
rem node.cmd，它把 Electron 当 node 跑（ELECTRON_RUN_AS_NODE=1）。
rem 拿它去启动 concurrently 时，concurrently 会把脚本路径也当成一条命令一起跑，
rem 那条命令立刻退出，-k 随即把 tsx 和 vite 一起杀掉 —— 表现就是「窗口一闪就关」。
rem 所以先找真 node.exe：PATH 里的 → 常见安装目录 → 都没有就明说，不硬跑。
set "NODE_EXE="
for /f "delims=" %%N in ('where node.exe 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%N"
if not defined NODE_EXE (
  for %%D in (
    "%ProgramFiles%\nodejs\node.exe"
    "%ProgramFiles(x86)%\nodejs\node.exe"
    "%LOCALAPPDATA%\Programs\nodejs\node.exe"
    "%APPDATA%\nvm\current\node.exe"
    "C:\nodejs\node.exe"
  ) do if not defined NODE_EXE if exist "%%~D" set "NODE_EXE=%%~D"
)
if not defined NODE_EXE goto :no_node
rem 排在 PATH 最前面：后面 concurrently 起的子命令里写的是裸 `node`，
rem 不排到前面的话子进程又会落到 node.cmd 上，等于没修
for %%I in ("!NODE_EXE!") do set "PATH=%%~dpI;!PATH!"
echo 使用 node："!NODE_EXE!"

rem ---- 依赖缺了才装（装的时候需要 pnpm）----
set "DEPS_OK=1"
if not exist "node_modules\concurrently\dist\bin\concurrently.js" set "DEPS_OK="
if not exist "server\node_modules\tsx\dist\cli.mjs" set "DEPS_OK="
if not exist "web\node_modules\vite\bin\vite.js" set "DEPS_OK="
if not defined DEPS_OK (
  echo 缺依赖，正在安装…
  call :pnpm install
  if errorlevel 1 (
    echo [X] 依赖没装上，看上面的报错。
    pause
    exit /b 1
  )
)

rem ---- sidecar（研究台的关键位引擎）----
rem 没建 venv 时服务端会退回 PATH 里的 python，一 import numpy 就崩，
rem 日志里只剩一句 ModuleNotFoundError，看不出是环境没装。这里提前说清楚；
rem 但不拦着启动 —— 看图、下单、方向状态条都不依赖它。
if not exist "sidecar\.venv\Scripts\python.exe" (
  echo [提示] 没找到 sidecar\.venv，研究台（关键位引擎）会起不来。
  echo        建法见 README「启动」一节：python -m venv sidecar\.venv
  echo        然后 sidecar\.venv\Scripts\pip install -r sidecar\requirements.txt
  echo        这次照常启动，只是研究台那几页用不了。
) else if not exist "sidecar\.venv\Lib\site-packages\numpy" (
  echo [提示] sidecar\.venv 在，但依赖没装全（缺 numpy），研究台会起不来。
  echo        补装：sidecar\.venv\Scripts\pip install -r sidecar\requirements.txt
)
if /i "%~1"=="prod" goto :prod

rem ======================= 开发模式 =======================
set "BUSY="
for %%P in (8787 5273) do (
  netstat -ano | findstr ":%%P " | findstr "LISTENING" >nul && set "BUSY=%%P"
)
if defined BUSY (
  echo [X] 端口 !BUSY! 已经被占用，先关掉占用它的进程：
  echo     查看占用：netstat -ano ^| findstr ":!BUSY! "
  echo     如果占它的是装好的「巡风」桌面版（默认就占 8787），先退出它，或者直接用桌面版。
  pause
  exit /b 1
)

echo.
echo   开发模式：改文件马上生效
echo     后端  server 下的 .ts 改动自动重启
echo     前端  web 下的改动热更新，不用刷新页面
echo     密钥  设置页保存即写进 server\.env 并热加载，不用重启
echo   页面  http://localhost:5273
echo   接口  http://127.0.0.1:8787
echo   停    Ctrl+C，或者直接关掉这个窗口
echo.
call :open_when_ready localhost 5273

"!NODE_EXE!" "node_modules\concurrently\dist\bin\concurrently.js" -k -n api,web -c cyan,magenta "cd /d server && node node_modules\tsx\dist\cli.mjs watch --clear-screen=false src/index.ts" "cd /d web && node node_modules\vite\bin\vite.js"
set "CODE=!ERRORLEVEL!"
echo.
echo 开发服务已停止。
if not "!CODE!"=="0" (
  echo 退出码 !CODE!，看上面的报错。
)
rem 这里一律停一下：以前只有非 0 才停，遇到「服务起来就被杀」的情况窗口会自己关掉，
rem 看着就像什么都没发生。停一下至少留得住上面的报错。
pause
exit /b !CODE!

rem ======================= 生产模式 =======================
:prod
set "BUSY="
netstat -ano | findstr ":8787 " | findstr "LISTENING" >nul && set "BUSY=1"
if defined BUSY (
  echo [X] 端口 8787 已经被占用，先关掉占用它的进程：
  echo     查看占用：netstat -ano ^| findstr ":8787 "
  echo     如果占它的是装好的「巡风」桌面版（默认就占 8787），先退出它，或者直接用桌面版。
  pause
  exit /b 1
)

if not exist "web\dist\index.html" (
  echo 正在打包前端…
  call :build_web
  if errorlevel 1 (
    echo [X] 打包失败，看上面的报错。
    pause
    exit /b 1
  )
)

echo.
echo   生产模式：改文件不会自动生效
echo   页面  http://127.0.0.1:8787
echo   停    Ctrl+C
echo.
call :open_when_ready 127.0.0.1 8787

cd /d "%~dp0server"
"!NODE_EXE!" node_modules\tsx\dist\cli.mjs src/index.ts
set "CODE=!ERRORLEVEL!"
echo.
echo 服务已停止。
if not "!CODE!"=="0" (
  echo 退出码 !CODE!，看上面的报错。
)
pause
exit /b !CODE!

rem ===============================================================
rem 找不到真 node.exe 时停在这里，说清楚原因
:no_node
echo [X] 没找到真正的 node.exe。
echo.
echo     PATH 里只有 DSH 桌面版的 node.cmd —— 它是把 Electron 当 node 跑的包装，
echo     用它启动 concurrently 会把脚本路径当成一条命令，服务一起来就被杀掉，
echo     窗口因此一闪就关。
echo.
echo     装一个 Node.js 22 或更高（https://nodejs.org），
echo     或者把 node.exe 所在目录加进用户 PATH，然后重开这个脚本。
pause
exit /b 1

rem ===============================================================
rem 子过程：调 pnpm（只在装依赖时用）
:pnpm
set "PNPM="
where pnpm.cmd >nul 2>nul && set "PNPM=pnpm.cmd"
if not defined PNPM if exist "%APPDATA%\dsh-desktop\harness\.desktop-bin\pnpm.cmd" (
  set "PATH=%APPDATA%\dsh-desktop\harness\.desktop-bin;!PATH!"
  set "PNPM=pnpm.cmd"
)
if not defined PNPM (
  echo [X] 找不到 pnpm.cmd，先装 pnpm：corepack enable 或 npm i -g pnpm
  exit /b 1
)
call !PNPM! %*
exit /b !ERRORLEVEL!

rem 子过程：打包前端
:build_web
cd /d "%~dp0web"
"!NODE_EXE!" node_modules\vite\bin\vite.js build
exit /b !ERRORLEVEL!

rem 子过程：等端口能连上再开浏览器  用法：call :open_when_ready 主机 端口
:open_when_ready
start "" /b powershell -NoProfile -ExecutionPolicy Bypass -Command "$end=(Get-Date).AddSeconds(90); while((Get-Date) -lt $end){ try { $c=New-Object Net.Sockets.TcpClient; $c.Connect('%~1',%~2); $c.Close(); Start-Process 'http://%~1:%~2'; break } catch { Start-Sleep -Milliseconds 400 } }"
exit /b 0
