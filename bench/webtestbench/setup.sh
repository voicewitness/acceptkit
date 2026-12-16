#!/bin/bash
# 给一轮跑分备好每个应用：起应用开发服务（60NN）、新建 acceptkit 项目、登记宿主和目标闸、起无窗口调试 Chrome（94NN）。
# 用法：setup.sh <跑分目录> <轮次名> <WebTestBench 数据集 jsonl> <应用编号…>
#   应用源码在 <跑分目录>/apps/<编号>（按 WebTestBench 仓库的说明准备）；本轮的东西都在 <跑分目录>/<轮次名>/<编号>/
# 无窗口（--headless）：macOS 上新起的 Chrome 会成为前台应用、抢走用户正在用的焦点
set -u
B=$1; ROUND=$2; DS=$3; shift 3
AK="$(cd "$(dirname "$0")/../.." && pwd)"; A="node $AK/bin/acceptkit.mjs"
for id in "$@"; do
  n=${id#WebTestBench_00}; P=60$n; C=94$n; R=$B/$ROUND/$id
  pkill -f "vite.*--port $P" 2>/dev/null; pkill -f "remote-debugging-port=$C" 2>/dev/null
  rm -rf "$R/proj"; mkdir -p "$R"; sleep 1
  # 执行者只能读到需求原文：从数据集里取出这一条的 instruction，标准清单不落到运行目录
  node -e 'const [ds,id,out]=process.argv.slice(1);const r=require("fs").readFileSync(ds,"utf8").trim().split("\n").map(JSON.parse).find(x=>x.index===id);if(!r)process.exit(2);require("fs").writeFileSync(out,r.instruction)' "$DS" "$id" "$R/instruction.txt" || { echo "$id 不在数据集里"; continue; }
  (cd "$B/apps/$id" && nohup npm run dev -- --port $P --strictPort > "$R/dev.log" 2>&1 &)
  $A project init "$R/proj" >/dev/null 2>&1
  mkdir -p "$R/proj/ops"
  node -e 'const j=require(process.argv[1]);delete j.ops["app-diag"];require("fs").writeFileSync(process.argv[2],JSON.stringify(j,null,2))' "$AK/examples/web-demo/ops/registry.json" "$R/proj/ops/registry.json"
  ( export ACCEPTKIT_PROJECT=$R/proj; cd "$R/proj"
    $A host add app --platform web --port $C >/dev/null 2>&1
    $A config add gate.allow localhost:$P --kind bundle --note "跑分被测应用，本机开发服务" >/dev/null 2>&1 )
  for i in $(seq 1 30); do curl -s -o /dev/null http://localhost:$P/ && break; sleep 1; done
  ( export ACCEPTKIT_PROJECT=$R/proj; cd "$R/proj"; $A browser "http://localhost:$P/" --headless 2>&1 | head -1 )
  echo "$id app=$P chrome=$C http=$(curl -s -o /dev/null -w '%{http_code}' http://localhost:$P/)"
done
