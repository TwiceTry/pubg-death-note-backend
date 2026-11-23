import { resolve } from 'node:path';
import { defineConfig } from 'prisma/config';

/**
 * Prisma 7 的 CLI 配置。
 *
 * 为什么需要这个文件：P7 把 `datasource.url` 从 schema 里移除了（改由 driver adapter
 * 在运行时传），但 `prisma migrate` 是独立进程，仍然需要一个连接地址 ——
 * 没有这个文件时任何 migrate 命令都会报
 * `The datasource.url property is required in your Prisma config file`。
 *
 * URL 解析：与 `PrismaService.resolveFileUrl` 保持一致 ——
 * `file:./dev.db` 里的 `./` 按 **prisma/ 目录**算（P5 的语义），
 * 否则会去项目根目录找，那里恰好有个升级时留下的空库（4KB），
 * 会让 `migrate status` 报「35 个迁移未应用」。
 */
const raw = process.env.DATABASE_URL || 'file:./dev.db';
const url = raw.startsWith('file:')
  ? 'file:' + resolve(__dirname, 'prisma', raw.slice('file:'.length))
  : raw;

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: { url },
});
