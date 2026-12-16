#!/bin/bash
# 关掉跑分起的调试 Chrome（94NN）和应用开发服务（60NN）。用法：teardown.sh <应用编号后两位…>（例：teardown.sh 25 82）
for n in "$@"; do pkill -f "remote-debugging-port=94$n" 2>/dev/null; pkill -f "vite.*--port 60$n" 2>/dev/null; done
sleep 1
echo "剩余跑分 Chrome：$(pgrep -f 'remote-debugging-port=94[0-9][0-9]' | wc -l | tr -d ' ')  应用服务：$(pgrep -f 'vite.*--port 60[0-9][0-9]' | wc -l | tr -d ' ')"
