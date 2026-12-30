#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[AgentDeck] 未找到 Node.js（需要 20+）。请先安装：https://nodejs.org"
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "[AgentDeck] 正在安装依赖（首次需要几分钟）..."
  npm ci || npm install --legacy-peer-deps
fi

if [ ! -f dist/renderer/index.html ]; then
  echo "[AgentDeck] 正在构建前端..."
  npm run build:web
fi
if [ ! -f dist/server/server.cjs ]; then
  node scripts/build-server.mjs
fi

PORT="${AGENTDECK_PORT:-17860}"
URL="http://127.0.0.1:${PORT}"
echo "[AgentDeck] 以 Node 浏览器模式启动：${URL}"
echo "[AgentDeck] 提示：需要「账号隔离网页窗口 / Cookie 导入 / 代理隔离」请改用桌面版：npm run dev"

(
  sleep 1.5
  if command -v open >/dev/null 2>&1; then open "${URL}" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "${URL}" >/dev/null 2>&1 || true
  fi
) &

exec node dist/server/server.cjs
