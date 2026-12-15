#!/bin/sh
# ============================================================
# 容器启动脚本：先迁移、再启动 Bun 服务
#
# 运行时为 Bun 1.4.5：
#   - GC 由代码调用内建 Bun.gc(true)（见 src/common/runtime.util.ts），
#     不需要 --expose-gc，也没有 NODE_OPTIONS 可拼；
#   - 直接运行 src/main.ts（Bun 原生转译 TS + emitDecoratorMetadata），无需构建 dist；
#   - Bun/JSC 没有 --max-old-space-size，旧的 NODE_HEAP_MB / NODE_EXPOSE_GC 已废弃；
#     如仍配置了会打印警告并忽略；
#   - MALLOC_* 只影响 glibc 原生分配（SQLite 原生库等），对 JSC 堆无效；
#     容器内存上限请交给 compose 的 cgroup（mem_limit），监控看 GET /pubg/api/memory。
# ============================================================
set -e

if [ -n "${NODE_HEAP_MB:-}" ] || [ -n "${NODE_EXPOSE_GC:-}" ]; then
  echo "[entrypoint] WARNING: NODE_HEAP_MB / NODE_EXPOSE_GC 仅对 Node 生效，Bun 运行时已忽略；内存上限请用容器 cgroup，GC 使用内建 Bun.gc" >&2
fi

echo "[entrypoint] runtime=Bun $(bun --version) · MALLOC_ARENA_MAX=${MALLOC_ARENA_MAX:-默认}"

# 迁移：驱动 schema-engine。失败就短路，容器起不来 —— 不会带着半旧表结构跑。
bun tools/migrate-deploy.mjs

# exec 让 bun 接管本进程的 PID；compose 的 init: true 再让 tini 做 PID 1
# 把 SIGTERM 转给它（主进程直接当 PID 1 会收不到默认动作的信号，干等 10 秒）。
# 直接运行 TS 源码，不需要 nest build / dist；tsconfig.json 由镜像一并提供。
exec bun src/main.ts
