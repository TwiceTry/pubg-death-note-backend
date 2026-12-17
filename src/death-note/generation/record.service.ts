// src/pubg/death-note-generation.service.ts
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { UserService } from '../../user/user.service';
import { NicknameService } from '../../user/nickname.service';
import { chunkIdsIn } from '../../common/query-shape.util';
import { DeathNoteStatusResult, DeathNoteOverview } from './types';

/** `account.b1a0753c8b3a464d…` → `account.b1a0753c…`（列表昵称缺失时的兜底） */
function shortAccountId(userId: string): string {
  return userId.length > 16 ? `${userId.slice(0, 16)}…` : userId;
}

@Injectable()
export class DeathNoteGenerationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly userService: UserService,
    private readonly nicknameService: NicknameService,
  ) {}

  // ============================================================
  // 公开 API - 数据查询
  // ============================================================

  /**
   * 根据用户 ID 查询死亡笔记生成记录
   *
   * @param userId - 用户 ID
   * @returns 死亡笔记生成记录，不存在时返回 null
   */
  async findByUserId(userId: string) {
    return this.prisma.client.deathNoteGeneration.findUnique({
      where: { userId },
    });
  }

  /**
   * 查询所有死亡笔记生成记录
   *
   * @returns 死亡笔记生成记录列表，按更新时间倒序
   */
  async findAll() {
    return this.prisma.client.deathNoteGeneration.findMany({
      orderBy: { updatedAt: 'desc' },
    });
  }

  /**
   * 检查用户是否存在死亡笔记生成记录
   *
   * @param userId - 用户 ID
   * @returns 是否存在记录
   */
  async exists(userId: string): Promise<boolean> {
    const generation = await this.findByUserId(userId);
    return !!generation;
  }

  /**
   * 检查用户死亡笔记是否已生成
   *
   * @param userId - 用户 ID
   * @returns 是否已生成
   */
  async isGenerated(userId: string): Promise<boolean> {
    const generation = await this.findByUserId(userId);
    return generation?.isGenerated ?? false;
  }

  // ============================================================
  // 公开 API - 数据管理
  // ============================================================

  /**
   * 创建死亡笔记生成记录
   *
   * 功能说明：
   * - 创建用户的死亡笔记生成记录
   * - 默认 isGenerated 为 false
   * - 默认开启定时增量更新
   *
   * @param userId - 用户 ID
   * @param data - 可选的初始配置
   * @returns 创建的记录
   */
  async create(
    userId: string,
    data: { isGenerated?: boolean; dailyIncrementalEnabled?: boolean },
  ) {
    return this.prisma.client.deathNoteGeneration.create({
      data: {
        userId,
        isGenerated: data.isGenerated ?? false,
        dailyIncrementalEnabled: data.dailyIncrementalEnabled ?? true,
      },
    });
  }

  /**
   * 更新生成状态
   *
   * @param userId - 用户 ID
   * @param isGenerated - 是否已生成
   * @returns 更新后的记录
   */
  async updateIsGenerated(userId: string, isGenerated: boolean) {
    return this.prisma.client.deathNoteGeneration.update({
      where: { userId },
      data: { isGenerated },
    });
  }

  /**
   * 重置生成状态
   *
   * 功能说明：
   * - 将 isGenerated 设置为 false
   * - 用于触发重新生成
   *
   * @param userId - 用户 ID
   * @returns 更新后的记录
   */
  async reset(userId: string) {
    return this.prisma.client.deathNoteGeneration.update({
      where: { userId },
      data: { isGenerated: false },
    });
  }

  /**
   * 删除用户的死亡笔记生成记录
   *
   * @param userId - 用户 ID
   * @returns 删除结果
   */
  async deleteByUserId(userId: string) {
    return this.prisma.client.deathNoteGeneration.deleteMany({
      where: { userId },
    });
  }

  // ============================================================
  // 公开 API - 状态查询
  // ============================================================

  /**
   * 获取死亡笔记生成状态
   *
   * 功能说明：
   * - 查询用户的生成记录
   * - 获取最新的相关任务状态和进度
   *
   * @param userId - 用户 ID
   * @returns 生成状态结果
   */
  async getGenerationStatus(userId: string): Promise<DeathNoteStatusResult> {
    const generation = await this.findByUserId(userId);

    if (!generation) {
      throw new Error(
        `No death note generation record found for user ${userId}`,
      );
    }

    const latestTask = await this.prisma.client.task.findFirst({
      where: { userId, type: { contains: 'death_note' } },
      orderBy: { createdAt: 'desc' },
      select: { status: true, progress: true, type: true },
    });

    return {
      isGenerated: generation.isGenerated,
      createdAt: generation.createdAt,
      latestTaskStatus: latestTask?.status ?? null,
      latestTaskProgress: latestTask?.progress ?? 0,
      latestTaskType: latestTask?.type ?? null,
    };
  }

  /**
   * 获取所有死亡笔记概览
   *
   * 功能说明：
   * - 获取所有用户的死亡笔记概览信息
   * - 并行查询用户信息、首次任务时间、最新任务状态
   * - 包含生成状态、任务进度、更新时间等
   *
   * @returns 死亡笔记概览列表
   */
  /**
   * 管理端：把某个玩家挂到首页推荐位 / 取消。
   *
   * 只改一条生成记录上的标记 —— 推荐与否是「这条记录」的属性，
   * 不值得为它多开一张表（多一张表就多一套迁移、接口和一致性检查）。
   */
  async setFeaturedByUserId(
    userId: string,
    featured: boolean,
    order?: number,
  ): Promise<{ userId: string; featured: boolean; featuredOrder: number }> {
    const gen = await this.prisma.client.deathNoteGeneration.findUnique({
      where: { userId },
    });
    if (!gen) {
      throw new Error(`没有这个玩家的死亡笔记记录：${userId}`);
    }
    const updated = await this.prisma.client.deathNoteGeneration.update({
      where: { userId },
      data: {
        featured,
        featuredOrder: order ?? gen.featuredOrder,
      },
    });
    return {
      userId: updated.userId,
      featured: updated.featured,
      featuredOrder: updated.featuredOrder,
    };
  }

  /**
   * 客户端落地页：已生成 + 被管理端推荐的玩家（按 featuredOrder 升序，同序按更新时间倒序）。
   *
   * 只回「能不能点进去看」需要的字段：昵称、对局数、最近更新时间。
   */
  async getFeaturedPlayers(limit = 8): Promise<
    Array<{
      userId: string;
      nickname: string;
      totalMatches: number;
      lastUpdateTime: Date | null;
    }>
  > {
    const gens = await this.prisma.client.deathNoteGeneration.findMany({
      where: { featured: true, isGenerated: true },
      orderBy: [{ featuredOrder: 'asc' }, { updatedAt: 'desc' }],
      take: limit,
    });
    if (gens.length === 0) return [];

    const userIds = gens.map((g) => g.userId);
    // `in` 固定分块（不足补哨兵）：避免 query plan cache 随人数抖动
    const users: Array<{ pubgId: string; nickname: string | null }> = [];
    const counts: Array<{ userId: string; _count: { _all: number } }> = [];
    for (const chunk of chunkIdsIn(userIds)) {
      const [u, c] = await Promise.all([
        this.prisma.client.user.findMany({
          where: { pubgId: { in: chunk } },
          select: { pubgId: true, nickname: true },
        }),
        this.prisma.client.userMatch.groupBy({
          by: ['userId'],
          where: { userId: { in: chunk } },
          _count: { _all: true },
        }),
      ]);
      users.push(...u);
      counts.push(...c);
    }

    const nickMap = new Map(users.map((u) => [u.pubgId, u.nickname]));
    const countMap = new Map(counts.map((c) => [c.userId, c._count._all]));

    return gens
      .filter((g) => nickMap.has(g.userId))
      .map((g) => ({
        userId: g.userId,
        nickname: nickMap.get(g.userId) as string,
        totalMatches: countMap.get(g.userId) ?? 0,
        lastUpdateTime: g.updatedAt,
      }));
  }

  async getAllOverviews(): Promise<DeathNoteOverview[]> {
    const generations = await this.prisma.client.deathNoteGeneration.findMany({
      orderBy: { updatedAt: 'desc' },
    });

    if (generations.length === 0) {
      return [];
    }

    const userIds = generations.map((g) => g.userId);

    // 注意：这里不再查 users 表取昵称 —— 统一走 NicknameService（history 优先）
    // `in` 固定分块（不足补哨兵）：概览一次覆盖全部玩家，人数会变。
    // 分块后 distinct/orderBy 按块各自生效 —— userId 在块间不重叠，语义等价。
    const firstTasks: Array<{ userId: string | null; createdAt: Date }> = [];
    const latestTasks: Array<{
      userId: string | null;
      status: string;
      progress: number;
      type: string;
      completedAt: Date | null;
    }> = [];
    for (const chunk of chunkIdsIn(userIds)) {
      const [f, l] = await Promise.all([
        this.prisma.client.task.findMany({
          where: { userId: { in: chunk } },
          orderBy: { createdAt: 'asc' },
          distinct: ['userId'],
          select: { userId: true, createdAt: true },
        }),
        this.prisma.client.task.findMany({
          where: { userId: { in: chunk } },
          orderBy: { createdAt: 'desc' },
          distinct: ['userId'],
          select: {
            userId: true,
            status: true,
            progress: true,
            type: true,
            completedAt: true,
          },
        }),
      ]);
      firstTasks.push(...f);
      latestTasks.push(...l);
    }

    // 昵称统一经 NicknameService 取（users.nickname 权威，history 兜底）
    const userMap = await this.nicknameService.currentNames(
      generations.map((g) => g.userId),
    );
    const firstTaskMap = new Map(
      firstTasks.map((t) => [t.userId, t.createdAt]),
    );
    const latestTaskMap = new Map(latestTasks.map((t) => [t.userId, t]));

    // 区服：概览页要显示每个玩家属于哪个区服（同族纠正后的真实值）
    const shardMap = new Map<string, string | null>();
    for (const chunk of chunkIdsIn(userIds)) {
      const rows = await this.prisma.client.user.findMany({
        where: { pubgId: { in: chunk } },
        select: { pubgId: true, shardId: true },
      });
      for (const r of rows) shardMap.set(r.pubgId, r.shardId);
    }

    return generations.map((gen) => {
      const latestTask = latestTaskMap.get(gen.userId);
      const firstCreatedAt = firstTaskMap.get(gen.userId);

      return {
        userId: gen.userId,
        // 昵称是「显示缓存」，缺了别写 Unknown —— 那会被当成昵称回传接口
        // （踩过：列表显示 Unknown，用户点「生成」→ 拿 'Unknown' 去查 → 404 ×3）。
        // 用 accountId 短码兜底，至少能定位到是哪条记录。
        nickname: userMap.get(gen.userId) || shortAccountId(gen.userId),
        shardId: shardMap.get(gen.userId) ?? null,
        isGenerated: gen.isGenerated,
        createdAt: gen.createdAt,
        dailyIncrementalEnabled: gen.dailyIncrementalEnabled,
        latestTaskStatus: latestTask?.status ?? null,
        latestTaskProgress: latestTask?.progress ?? 0,
        latestTaskType: latestTask?.type ?? null,
        firstRequestTime: firstCreatedAt ?? gen.createdAt,
        lastUpdateTime: latestTask?.completedAt ?? null,
        featured: gen.featured,
        featuredOrder: gen.featuredOrder,
      };
    });
  }
}
