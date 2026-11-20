#!/bin/bash
# 客户端接口冷启动延时测量。
#
# 用法：先重启后端（清空 rangeCache / SimpleCache / detectors），再跑本脚本。
# 每个接口连打两次：第一次是冷态，第二次热态（走缓存）。
#
# 为什么必须重启：缓存全在内存，重启即空。用不同参数也能造冷 key，
# 但那样测的是「新 key 的首次」而不是真正的进程冷启动。

B=http://localhost:3000/api/v1
N=${1:-andySOSOS}
SN=$B/sniping/nickname/$N
DN=$B/death-note/nickname/$N

# 取一个真实 matchId（避免硬编码）
MID=$(curl -sS -m 20 "$DN/matches?date=2026-11-19" 2>/dev/null \
  | python3 -c "import json,sys;d=json.load(sys.stdin)['data'];print(d['days'][0]['matches'][0]['matchId'])" 2>/dev/null)
PID=$(curl -sS -m 20 "$SN/board?level=alarm&limit=1" 2>/dev/null \
  | python3 -c "import json,sys;d=json.load(sys.stdin)['data'];print((d.get('items') or [{}])[0].get('suspectUserId',''))" 2>/dev/null)

t() {
  local label="$1" url="$2"
  local c h
  c=$(curl -sS -o /dev/null -w "%{time_total}" -m 120 "$url" 2>/dev/null)
  h=$(curl -sS -o /dev/null -w "%{time_total}" -m 120 "$url" 2>/dev/null)
  printf "  %-46s 冷 %7.0fms   热 %6.1fms\n" "$label" "$(echo "$c*1000" | bc)" "$(echo "$h*1000" | bc)"
}

echo "  目标: $N"
echo "  ── 狙击分析 ─────────────────────────────────────────"
t "status（无条件，无缓存）"            "$SN/status"
t "status?from&to（近 30 天）"          "$SN/status?from=2026-10-20&to=2026-11-19"
t "board?level=alarm（无范围）"         "$SN/board?level=alarm&limit=100"
t "board?level=all&from&to（近 7 天）"  "$SN/board?level=all&limit=100&from=2026-11-13&to=2026-11-19"
t "board 全部档（拆三次等值查询）"       "$SN/board?level=all&limit=528"
t "matches（按场，首页）"                "$SN/matches?limit=20&offset=0"
t "find?q=a"                            "$SN/find?q=a"
t "flagged-ids"                         "$SN/flagged-ids"
t "daily-ratio"                         "$SN/daily-ratio"
t "match-badges（20 场）"                "$SN/match-badges?matchIds=$MID"
t "match/:id（单场）"                    "$SN/match/$MID"
[ -n "$PID" ] && t "suspect/:pid（详情）"        "$SN/suspect/$PID"
[ -n "$PID" ] && t "suspect/:pid/evidence（20条）" "$SN/suspect/$PID/evidence?limit=20"
t "transitions?days=30"                 "$SN/transitions?days=30"

echo "  ── 死亡笔记 ─────────────────────────────────────────"
t "available-dates"                     "$DN/available-dates"
t "matches?date（单日）"                 "$DN/matches?date=2026-11-19"
t "matches?start&end（近 30 天）"        "$DN/matches?startDate=2026-10-20&endDate=2026-11-19"
t "matches?start&end（近 90 天）"        "$DN/matches?startDate=2026-08-22&endDate=2026-11-19"
t "matches?page（分页式）"               "$DN/matches?page=1&limit=30"
t "kill-details（单场明细）"             "$DN/match/$MID/kill-details"
