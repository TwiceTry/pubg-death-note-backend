import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { chunkIdsIn } from '../common/query-shape.util';

/** 昵称解析结果（入口层用） */
export interface ResolvedPlayer {
  pubgId: string;
  nickname: string;
  shardId: string | null;
  /**
   * 命中方式：
   * - `current`：命中 `users.nickname`（当前名）
   * - `history`：命中历史快照（改过名，老链接/老分享还能用）
   */
  matchedBy: 'current' | 'history';
}

/** 跨区/多人同名的候选（让前端选一次） */
export interface PlayerCandidate {
  pubgId: string;
  nickname: string;
  shardId: string | null;
}

export interface ResolveResult {
  /** 唯一命中 */
  player?: ResolvedPlayer;
  /** 命中多个（跨区同名 / 昵称被多人用过）；前端弹一次选择 */
  candidates?: PlayerCandidate[];
}

/**
 * 玩家标识：昵称 ↔ pubgId 的唯一翻译层。
 *
 * ## 为什么需要它
 *
 * 项目里「昵称」和「accountId」被混着当标识用：
 * - URL / 分享链接用昵称（人要看懂）
 * - 事件、关联表用 accountId（稳定）
 *
 * 中间缺一个**唯一**的翻译点，于是 20+ 个接口各自 `findFirst({ nickname })`，
 * 结果处处不一致：改名后老链接查不到、跨区同名取到错的、每次都只认当前名。
 *
 * ## 三条规则
 *
 * 1. **URL 里出现昵称**（用户可见），进来先 `resolve()` 成 pubgId；
 * 2. 之后所有请求/存储/关联**只用 pubgId**（`namesByIds()` 只负责展示）；
 * 3. 命中曾用名时返回 `matchedBy: 'history'`，前端据此 `router.replace` 成新名。
 *
 * 只查本地库，**不调外部 API**（写入路径是 `UserService.resolveFreshByNickname`）。
 */
@Injectable()
export class PlayerIdentityService {
  /** 批量换名单次上限（再大就走分块，但接口层限制一次别太多） */
  static readonly MAX_NAMES = 200;

  constructor(private readonly prisma: PrismaService) {}

  /**
   * 昵称 → 玩家。
   *
   * 查找顺序：
   * 1. `users.nickname`（当前名，走 `(shard_id, nickname)` 索引）
   * 2. `user_info_history.nickname`（**曾用名** —— 改名后老链接不该 404）
   *
   * 同名多人（跨区 / 曾被不同账号用过）时返回 `candidates` 而不是随便取一个。
   */
  async resolve(nickname: string, shard?: string): Promise<ResolveResult> {
    const name = (nickname ?? '').trim();
    if (!name) throw new BadRequestException('昵称不能为空');

    // ① 当前名
    const current = await this.prisma.client.user.findMany({
      where: { nickname: name, ...(shard ? { shardId: shard } : {}) },
      select: { pubgId: true, nickname: true, shardId: true },
      take: 10,
    });

    if (current.length === 1) {
      return {
        player: {
          pubgId: current[0].pubgId,
          nickname: current[0].nickname,
          shardId: current[0].shardId,
          matchedBy: 'current',
        },
      };
    }
    if (current.length > 1) {
      return { candidates: current.map((r) => ({ ...r })) };
    }

    // ② 曾用名：同一昵称可能被多个账号用过（也可能就是这位改过名）
    const hist = await this.prisma.client.userInfoHistory.findMany({
      where: { nickname: name },
      select: { pubgId: true },
      orderBy: { observedAt: 'desc' },
      take: 20,
    });
    const ids = [...new Set(hist.map((h) => h.pubgId))];
    if (!ids.length) {
      throw new NotFoundException(`没有昵称或曾用名为「${name}」的玩家`);
    }

    // 历史里同名的账号数有界（take 20），分块保持 SQL 形状固定
    const users: Array<{
      pubgId: string;
      nickname: string;
      shardId: string | null;
    }> = [];
    for (const chunk of chunkIdsIn(ids)) {
      users.push(
        ...(await this.prisma.client.user.findMany({
          where: { pubgId: { in: chunk }, ...(shard ? { shardId: shard } : {}) },
          select: { pubgId: true, nickname: true, shardId: true },
        })),
      );
    }

    if (users.length === 1) {
      return {
        player: {
          pubgId: users[0].pubgId,
          nickname: users[0].nickname,
          shardId: users[0].shardId,
          matchedBy: 'history',
        },
      };
    }
    if (users.length > 1) {
      return { candidates: users.map((r) => ({ ...r })) };
    }

    throw new NotFoundException(`没有昵称或曾用名为「${name}」的玩家`);
  }

  /** 必须命中的版本（业务入口用）：跨区同名时取第一个会静默出错，所以直接报错 */
  async resolveOne(nickname: string, shard?: string): Promise<ResolvedPlayer> {
    const r = await this.resolve(nickname, shard);
    if (r.player) return r.player;
    throw new NotFoundException(
      `昵称「${nickname}」对应多个玩家（跨区同名或曾用名冲突），请带上 shard 或改用 pubgId`,
    );
  }

  /**
   * pubgId → 昵称（**只用于展示**）。
   *
   * 返回的 Map 里没有某个 id = 库里的确没有这个账号，调用方自己降级
   * （例如显示 `account.xxx` 的截断形式）。
   */
  async namesByIds(
    ids: readonly string[],
  ): Promise<Map<string, { nickname: string; shardId: string | null }>> {
    const out = new Map<string, { nickname: string; shardId: string | null }>();
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return out;

    for (const chunk of chunkIdsIn(unique)) {
      const rows = await this.prisma.client.user.findMany({
        where: { pubgId: { in: chunk } },
        select: { pubgId: true, nickname: true, shardId: true },
      });
      for (const r of rows) {
        out.set(r.pubgId, { nickname: r.nickname, shardId: r.shardId });
      }
    }
    return out;
  }
}