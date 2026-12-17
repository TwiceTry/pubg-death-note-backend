import { Injectable } from '@nestjs/common';
import { Analyzer } from '../../analyzer.registry';
import type {
  MatchAnalysisContext,
  MatchAnalyzer,
} from '../../analyzer.interface';
import { DualOutputLoggerService } from '../../../common/dual-output-logger.service';
import {
  RosterWriterService,
  type RosterPlayer,
} from './roster-writer.service';

/**
 * 从一场比赛的遥测里抽出**全场玩家**的 `accountId → nickname`。
 *
 * ## 为什么用 `LogMatchStart`
 *
 * 它是唯一带完整花名册的事件（`characters[]`）。其他事件只覆盖「出现过的」：
 *
 * ```
 * LogPlayerPosition   跳伞/跑动过的人 —— 挂机或早退的没有
 * LogPlayerKill       参与过击杀的人 —— 更多人都没有
 * LogParachuteLanding 落地的人 —— 空中被打掉的不算
 * ```
 *
 * 一场 100 人的比赛，只靠位置事件能拿到 80~95 个，靠 `LogMatchStart` 是 100 个。
 *
 * ## 兜底
 *
 * 老遥测（PUBG 早期版本）可能没有 `LogMatchStart`。那时候扫一遍带 `character`
 * 的事件凑 —— 覆盖不全，但总比没有好。
 *
 * 兜底会遍历整个数组（30MB），所以**只在确实没有 `LogMatchStart` 时才走**。
 */
function pickPlayers(events: readonly unknown[]): RosterPlayer[] {
  const out = new Map<string, string>();

  for (const e of events as Array<Record<string, any>>) {
    if (e?._T !== 'LogMatchStart') continue;
    for (const c of e.characters ?? []) {
      const id = c?.character?.accountId;
      const name = c?.character?.name;
      if (id && name) out.set(id, name);
    }
    // 只有一条 LogMatchStart，拿到就走
    return [...out].map(([pubgId, nickname]) => ({ pubgId, nickname }));
  }

  // 兜底：没有名册事件，扫带 character 的
  for (const e of events as Array<Record<string, any>>) {
    const ch = e?.character;
    if (ch?.accountId && ch?.name) out.set(ch.accountId, ch.name);
  }
  return [...out].map(([pubgId, nickname]) => ({ pubgId, nickname }));
}

/**
 * 玩家名册插件：**每场比赛采集全场昵称**，维护改名历史。
 *
 * ## 为什么是 core
 *
 * `nickname_history` 是基础数据 —— 死亡笔记的「xxx 改名为 yyy」、狙击分析的
 * 嫌疑人列表、管理端的玩家检索全靠它。关掉它等于「昵称永久停更」，
 * 用户只会看到一堆过时的名字。
 *
 * ## 和 `scheduled-task` 的 `roster_all` 什么关系
 *
 * 两者互补，不是重复：
 *
 * ```
 * 本插件      每场比赛跑一次，从遥测里采「这场有谁」  → 及时、覆盖全场
 * roster_all  定时巡检，拿库里的 pubgId 调 API 查现名 → 能发现「再也没打过比赛」的人改名
 * ```
 *
 * 本插件管「打比赛的瞬间」，`roster_all` 管「长期没打的人」。
 */
@Analyzer()
@Injectable()
export class RosterAnalyzer implements MatchAnalyzer {
  /**
   * 2026-12-17 由 `roster` 更名：职责已从「只采昵称」扩到「玩家档案」
   * （昵称 / 当前战队 / 封禁状态）。
   *
   * 旧名兼容：历史任务参数里的 `stages: ['roster']` 由
   * `AnalysisRunnerService.selectAnalyzers` 的别名映射接住。
   * 此插件是 `core`（永不进 enabled/disabled 列表），所以库里没有需要迁移的旧名。
   */
  readonly name = 'player_profile';
  readonly label = '玩家档案';
  readonly description =
    '从每场比赛采集全场玩家档案：昵称、当前战队、封禁状态，维护改名/换队历史';

  /**
   * 0 —— 比 `kills`(1) 更早。
   *
   * 虽然目前没有插件在 `analyze` 里读昵称，但「基础事实先于分析」这个顺序
   * 在语义上更合理，将来有插件要 `ctx.deps.roster` 也不会踩空。
   */
  readonly order = 0;

  /**
   * 核心能力，**不可关闭**。
   *
   * 关掉之后 `nickname_history` 不再更新 —— 死亡笔记会显示旧名字，
   * 狙击分析的嫌疑人列表里会出现「同一个人两个名字」。
   */
  readonly core = true;

  /** 不占玩家详情「分析」列 —— 它不是分析，是采集 */
  readonly summary = 'none' as const;

  readonly tables = ['nickname_history'];
  /** 战队成员历史由昵称巡检写入（与昵称共用内核），见 `conventions.md §16` */
  readonly scope = 'match' as const;

  /**
   * 实测（98 人的场）：
   *
   * ```
   * 首次（9 新 + 10 改）  242ms
   * 热路径（0 新 0 改）   ~80ms → 优化后 ~10ms
   * ```
   *
   * 填 0.1 而不是 0.01：新昵称批量涌入时（全量重解析）会走慢路径。
   * 估小了不快筛，估大了会让该跑的场次被跳过 —— 宁可填大。
   */
  readonly costPerMatch = 0.1;

  constructor(
    private readonly writer: RosterWriterService,
    private readonly logger: DualOutputLoggerService,
  ) {}

  async analyze(ctx: MatchAnalysisContext): Promise<{ count: number }> {
    const players = pickPlayers(ctx.telemetryEvents ?? []);
    if (!players.length) return { count: 0 };

    const r = await this.writer.save(players, ctx.playedAt);

    // 只在新发现/改名时打 —— 每场都打会刷屏（一场 100 人也 100 行日志）
    if (r.created > 0 || r.updated > 0) {
      this.logger.log(
        `[名册] ${ctx.matchId.slice(0, 8)} 采 ${r.total} 人 / 新昵称 ${r.created} / 更新 ${r.updated}`,
      );
    }

    return { count: r.total };
  }
}
