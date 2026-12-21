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
  /** 这个名字是对方的当前名还是曾用名 */
  matchedBy: 'current' | 'history';
}

/**
 * 应用场景：昵称被复用时（当前名 / 曾用名都有命中），
 * 用「谁在这个场景有数据」来消歧。
 *
 * - `sniping`：`sniper_targets` 有记录（有狙击分析）
 * - `death-note`：`death_note_generations` 有记录（生成过死亡笔记）
 */
export type PlayerScene = 'death-note' | 'sniping';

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
  async resolve(
    nickname: string,
    shard?: string,
    scene?: PlayerScene,
  ): Promise<ResolveResult> {
    const name = (nickname ?? '').trim();
    if (!name) throw new BadRequestException('昵称不能为空');

    // ① 当前名（可能 0 / 1 / 多个）
    const current = await this.prisma.client.user.findMany({
      where: { nickname: name, ...(shard ? { shardId: shard } : {}) },
      select: { pubgId: true, nickname: true, shardId: true },
      take: 10,
    });

    // ② 曾用名：**不管当前名有没有命中都要查**。
    //
    // 昵称会被复用：A 改名后 B 改成了 A 的旧名。此时 `/n/<旧名>` 既可能
    // 指当前的 B（主动搜索/现在的名字），也可能指当时的 A（老分享链接）。
    // 只查「当前名未命中才回退历史」会把老链接直接判给 B。
    const hist = await this.prisma.client.userInfoHistory.findMany({
      where: { nickname: name },
      select: { pubgId: true },
      orderBy: { observedAt: 'desc' },
      take: 20,
    });
    const histIds = [...new Set(hist.map((h) => h.pubgId))];

    const candidates: ResolvedPlayer[] = current.map((r) => ({
      pubgId: r.pubgId,
      nickname: r.nickname,
      shardId: r.shardId,
      matchedBy: 'current' as const,
    }));

    const seen = new Set(candidates.map((c) => c.pubgId));
    const extraIds = histIds.filter((id) => !seen.has(id));
    if (extraIds.length) {
      for (const chunk of chunkIdsIn(extraIds)) {
        const rows = await this.prisma.client.user.findMany({
          where: {
            pubgId: { in: chunk },
            ...(shard ? { shardId: shard } : {}),
          },
          select: { pubgId: true, nickname: true, shardId: true },
        });
        for (const r of rows) {
          candidates.push({ ...r, matchedBy: 'history' });
        }
      }
    }

    if (!candidates.length) {
      throw new NotFoundException(`没有昵称或曾用名为「${name}」的玩家`);
    }
    if (candidates.length === 1) {
      return { player: candidates[0] };
    }

    // 多个候选：先按应用场景挑「该场景有数据的那个」；
    // 仍有多个（或都没数据）→ 交给用户选
    if (scene) {
      const picked = await this.pickByScene(candidates, scene);
      if (picked.length === 1) return { player: picked[0] };
    }
    return {
      candidates: candidates.map((c) => ({
        pubgId: c.pubgId,
        nickname: c.nickname,
        shardId: c.shardId,
        matchedBy: c.matchedBy,
      })),
    };
  }

  /**
   * 按应用场景过滤候选：只保留「在该场景有数据」的玩家。
   *
   * 典型场景：老链接 `/n/<旧名>` 打开死亡笔记页 —— 两个同名候选里只有
   * 一个「生成过死亡笔记」，就选他，不用打扰用户。
   */
  private async pickByScene(
    list: ResolvedPlayer[],
    scene: PlayerScene,
  ): Promise<ResolvedPlayer[]> {
    const ids = list.map((p) => p.pubgId);
    let has: Set<string>;

    if (scene === 'sniping') {
      const rows = await this.prisma.client.sniperTarget.findMany({
        // qs-allow: 候选 ≤ 30（take 10 + take 20）
        where: { userId: { in: ids } },
        select: { userId: true },
      });
      has = new Set(rows.map((r) => r.userId));
    } else if (scene === 'death-note') {
      const rows = await this.prisma.client.deathNoteGeneration.findMany({
        // qs-allow: 候选 ≤ 30（take 10 + take 20）
        where: { userId: { in: ids } },
        select: { userId: true },
      });
      has = new Set(rows.map((r) => r.userId));
    } else {
      return list;
    }

    const picked = list.filter((p) => has.has(p.pubgId));
    // 都没数据就不凭场景瞎选 —— 交回给用户
    return picked.length ? picked : list;
  }

  async resolveOne(
    nickname: string,
    shard?: string,
    scene?: PlayerScene,
  ): Promise<ResolvedPlayer> {
    const r = await this.resolve(nickname, shard, scene);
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
