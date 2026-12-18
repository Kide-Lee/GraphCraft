#!/usr/bin/env bash
# Recipe Loom — Linux / macOS 一键启动（对应 Windows 的 start.cmd）
set -euo pipefail

cd "$(dirname "$0")"

URL="http://127.0.0.1:5173"

open_browser() {
  # 等开发服务起来再打开浏览器；打不开也不影响启动
  for _ in $(seq 1 60); do
    if curl -fsS -o /dev/null "$URL" 2>/dev/null; then
      break
    fi
    sleep 0.5
  done
  for opener in xdg-open open wslview; do
    if command -v "$opener" >/dev/null 2>&1; then
      "$opener" "$URL" >/dev/null 2>&1 || true
      return
    fi
  done
  echo "请在浏览器中打开 $URL"
}

if ! command -v node >/dev/null 2>&1; then
  echo "未找到 Node.js。请先安装 Node.js 20.19+（推荐 Node 24）。" >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "当前 Node.js 版本为 $(node -v)，需要 20.19+（推荐 Node 24）。" >&2
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "正在安装依赖，请稍候..."
  npm install --no-audit --no-fund
fi

# 依赖可能是在其它系统（例如 Windows）上安装的，原生绑定会不匹配。
# 这种情况 dev server 启动会失败，这里给出明确提示。
if [ "$(uname -s)" != "Darwin" ] && ! ls node_modules/@rolldown/binding-linux-* >/dev/null 2>&1; then
  if ls node_modules/@rolldown/binding-win32-* >/dev/null 2>&1; then
    echo "检测到 node_modules 是在 Windows 上安装的，正在为当前系统重新安装..."
    rm -rf node_modules
    npm install --no-audit --no-fund
  fi
fi

echo "正在启动配方织机：$URL"
open_browser &
exec npm run dev
