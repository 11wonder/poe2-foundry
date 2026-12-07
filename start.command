#!/bin/bash
set -e
cd "$(dirname "$0")"

echo "=========================================="
echo "  P2F · PoE2 Foundry 启动中..."
echo "=========================================="

if ! command -v python3 >/dev/null 2>&1; then
  echo "[错误] 未检测到 python3，请先安装 Python 3.9+：https://www.python.org/downloads/"
  read -r -p "按回车键退出..."
  exit 1
fi

python3 -u web_ui.py
