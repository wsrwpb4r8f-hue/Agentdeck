@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [AgentDeck] 未找到 Node.js（需要 20+）。请先安装：https://nodejs.org
  pause
  exit /b 1
)

if not exist node_modules (
  echo [AgentDeck] 正在安装依赖（首次需要几分钟）...
  call npm ci
  if errorlevel 1 call npm install --legacy-peer-deps
)

if not exist dist\renderer\index.html (
  echo [AgentDeck] 正在构建前端...
  call npm run build:web
)
if not exist dist\server\server.cjs (
  call node scripts\build-server.mjs
)

set PORT=17860
if not "%AGENTDECK_PORT%"=="" set PORT=%AGENTDECK_PORT%
echo [AgentDeck] 以 Node 浏览器模式启动：http://127.0.0.1:%PORT%
echo [AgentDeck] 提示：需要「账号隔离网页窗口 / Cookie 导入 / 代理隔离」请改用桌面版：npm run dev
start "" "http://127.0.0.1:%PORT%"
node dist\server\server.cjs
endlocal
