#!/bin/sh
# ============================================================
# 容器启动脚本：先迁移、再起服务
#
# 为什么不把 node 参数直接写在 CMD 里：这两个参数**要按机器调**——
# 小机器要压堆上限、内存宽裕的机器可以放宽，改一次镜像 5 分钟不值当。
# 所以改成环境变量驱动，改完 `docker compose up -d` 重启即可（不用重建镜像）。
#
#   NODE_HEAP_MB      V8 老生代上限（MB），默认 1536
#   NODE_EXPOSE_GC    暴露 global.gc()，默认 1（代码每 20 场要强制回收一次）
#
# 其余调参仍可走 NODE_OPTIONS（Node 24 已验证 `--expose-gc` 也允许放进去），
# 本脚本会把它拼在前面、并在末尾补一个权威的 --max-old-space-size
# （重复的 --max-old-space-size 会先被删掉，避免「设了不生效」）。
# ============================================================
set -e

HEAP_MB="${NODE_HEAP_MB:-1536}"

GC_FLAG=""
case "$(printf '%s' "${NODE_EXPOSE_GC:-1}" | tr '[:upper:]' '[:lower:]')" in
  1 | true | yes | on) GC_FLAG="--expose-gc" ;;
  *) GC_FLAG="" ;;
esac

# 去掉用户 NODE_OPTIONS 里已有的堆设置（保留其它参数，例如 --enable-source-maps）
USER_OPTS="$(printf '%s' "${NODE_OPTIONS:-}" | sed 's/--max-old-space-size=[0-9]*//g; s/--max-old-space-size [0-9]*//g; s/--expose-gc//g' | tr -s ' ' | sed 's/^ *//; s/ *$//')"

NODE_OPTIONS="$USER_OPTS $GC_FLAG --max-old-space-size=$HEAP_MB"
NODE_OPTIONS="$(printf '%s' "$NODE_OPTIONS" | tr -s ' ' | sed 's/^ *//; s/ *$//')"
export NODE_OPTIONS

echo "[entrypoint] NODE_OPTIONS=$NODE_OPTIONS"

# 迁移：驱动 schema-engine。失败就短路，容器起不来 —— 不会带着半旧表结构跑。
node tools/migrate-deploy.mjs

# exec 让 node 接管本进程的 PID；compose 的 init: true 再让 tini 做 PID 1
# 把 SIGTERM 转给它（node 直接当 PID 1 会收不到默认动作的信号，干等 10 秒）。
exec node dist/main
