import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { DualOutputLoggerService } from '../../../common/dual-output-logger.service';
import { NicknameService } from '../../../user/nickname.service';

export interface RosterPlayer {
  pubgId: string;
  nickname: string;
}

export interface RosterSaveResult {
  /** 本场采到的玩家数 */
  total: number;
  /** 新写入的历史行（首次出现 + 改名 + 重放补记） */
  created: number;
  /** 推进了当前值的账号数（昵称变了） */
  updated: number;
  /** 同步了 `users.nickname` 的账号数（含首次建行） */
  users: number;
  /** 实际写了几条 SQL，排查性能用 */
  ops: number;
}

/** AI 怪物（`Monster.Bear-1` 之类）不是玩家，不进 `users` */
const BOT_PREFIX = 'Monster.';

const isBot = (pubgId: string) => pubgId.startsWith(BOT_PREFIX);

/**
 * 遥测 → 玩家昵称（`user_info_history` + `users.nickname`）。
 *
 * ## 数据从哪来
 *
 * `LogMatchStart.characters` —— 一场比赛的全场玩家（`accountId` + `name`）。
 * 这是**唯一完整**的来源：其他事件（位置/击杀）只覆盖「出现过的」，漏掉挂机、
 * 中途掉线、以及没和任何人交火的。
 *
 * ## 写什么
 *
 * 规则全部在 `NicknameService.recordMany()` / `info-history.util.ts`：
 *
 * | 场景 | 行为 |
 * |---|---|
 * | 首次出现 | 建 `users` 行 + 写基线历史（`changes='{}'`） |
 * | 昵称变了 | 写 1 行历史（`changes.nickname = {from,to}`）+ 更新 `users.nickname` |
 * | 昵称没变 | **什么都不写**（不像旧模型那样每场都推 `lastSeenAt`） |
 * | 重放老比赛（`playedAt` 早于已有历史） | 只补一行「过去的事实」，不改当前值 |
 *
 * 2026-12-17 之前这里有一套自己的批量 upsert（为了把 140 条语句/场压下来）；
 * 换成快照模型后「没变化就不写」，反而比原来更省 —— 一场 98 人通常只有 0~2 人改名。
 *
 * 跳过 AI 怪物：它们也在遥测里，但不是玩家，写进 `users` 会让「玩家数」失真。
 */
@Injectable()
export class RosterWriterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly nicknameService: NicknameService,
    private readonly logger: DualOutputLoggerService,
  ) {}

  async save(
    players: RosterPlayer[],
    playedAt: number | null,
  ): Promise<RosterSaveResult> {
    const empty: RosterSaveResult = {
      total: 0,
      created: 0,
      updated: 0,
      users: 0,
      ops: 0,
    };
    if (!players.length) return empty;

    const at = playedAt ? new Date(playedAt) : new Date();

    // 去重 + 过滤 AI 怪物
    const byId = new Map<string, string>();
    for (const p of players) {
      const id = (p.pubgId ?? '').trim();
      const name = (p.nickname ?? '').trim();
      if (!id || !name || isBot(id)) continue;
      byId.set(id, name);
    }
    if (!byId.size) return { ...empty, total: players.length };

    const r = await this.nicknameService.recordMany(
      [...byId].map(([pubgId, nickname]) => ({ pubgId, nickname, at })),
      { source: 'match' },
    );

    // ops 只用于排查性能：一次快照查 + 一次历史查 + 一次写入
    return {
      total: players.length,
      created: r.historyRows,
      updated: r.updated,
      users: r.created + r.updated,
      ops: 3,
    };
  }
}
