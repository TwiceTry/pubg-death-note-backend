// src/user/user.service.ts
import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NicknameService } from './nickname.service';
import { PubgApiService } from '../api-client/pubg-api.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { USER_CACHE_EXPIRY_MS } from '../api-client/constants';

@Injectable()
export class UserService {
  constructor(
    private prisma: PrismaService,
    private pubgApi: PubgApiService,
    private logger: DualOutputLoggerService,
    private nicknameService: NicknameService,
  ) {}

  // ============================================================
  // 公开 API - 用户查询
  // ============================================================

  /**
   * 通过用户昵称获取用户信息
   *
   * 功能说明：
   * - 优先从数据库缓存读取（1天内有效）
   * - 缓存过期时调用 API 获取最新信息
   * - 检测昵称变更并更新数据库
   *
   * @param nickname - 用户昵称
   * @returns 用户信息，包含用户 ID 和昵称
   */
  async getUserByNickname(
    nickname: string,
    opts: { localOnly?: boolean } = {},
  ): Promise<{ id: string; name: string }> {
    try {
      // 1. 尝试从数据库获取
      let user = await this.prisma.client.user.findFirst({
        where: { nickname },
      });

      if (user) {
        // 2. 检查用户信息是否需要更新（超过 1 天）
        // localOnly 时不刷：调用方只关心「本地有没有这个人」，
        // 不需要最新昵称（比如删除操作）。
        const shouldUpdate =
          !opts.localOnly && this.shouldUpdateUser(user.updatedAt);
        if (shouldUpdate) {
          try {
            // 3. 调用 API 获取最新信息
            const latestUserInfo =
              await this.pubgApi.getPlayerByNickname(nickname);

            // 4. 检查是否改名
            if (latestUserInfo.id !== user.pubgId) {
              // 用户 ID 不匹配，可能是昵称被其他用户使用
              await this.nicknameService.record(
                latestUserInfo.id,
                latestUserInfo.name,
              );
              return latestUserInfo;
            }

            // 5. 记一次「这个 id 现在叫这个名字」（统一走 NicknameService：users 是当前名权威，history 追加）
            await this.nicknameService.record(
              user.pubgId,
              latestUserInfo.name,
            );
            user = { ...user, nickname: latestUserInfo.name };
          } catch (error) {
            // API 调用失败，返回数据库中的记录
            this.logger.warn(
              `Failed to update user info, using cached data:`,
              error,
            );
          }
        }

        return { id: user.pubgId, name: user.nickname };
      }

      // 6. 数据库未命中
      //
      // localOnly 时**不调 API**：调用方只想知道「本地有没有」。
      // 调 API 查一个不存在的昵称要 ~18 秒（重试 3 次 × 超时），
      // 而结果必然是「没有」—— 纯粹浪费（实测删除接口因此超时）。
      if (opts.localOnly) {
        throw new NotFoundException(`本地没有昵称为「${nickname}」的玩家`);
      }
      const userInfo = await this.pubgApi.getPlayerByNickname(nickname);

      // 7. 落库：users（当前昵称）+ history（追加历史）
      await this.nicknameService.record(userInfo.id, userInfo.name);

      return userInfo;
    } catch (error) {
      this.logger.error(`Error getting user by nickname ${nickname}:`, error);
      throw error;
    }
  }

  /**
   * 昵称 → accountId，**强制走官方接口**（不读、不兜底本地缓存）。
   *
   * ## 什么时候必须用这个
   *
   * 「新建一个玩家的死亡笔记」—— 这是一次**录入**，昵称是用户手打的，
   * 可能是旧名、可能是别人改名后的空位。此时相信本地缓存就是错的：
   *
   * - `getUserByNickname()` 是 cache-first：本地有同名记录就直接返回，
   *   哪怕那人早就改名了；而且 API 失败时它会**静默**回退到缓存值
   * - 一旦缓存里的 accountId 已经不对，后面所有数据都会挂到错误的账号上，
   *   而且是静默的（列表里只显示一个昵称，看不出错）
   *
   * 所以录入路径用这个：只认官方接口的返回，失败就抛（让调用方明确报错），
   * 成功后把「官方返回的现名」写回 `users`，顺带修正缓存。
   *
   * @throws 昵称不存在 / 已改名时，`pubgApi.getPlayerByNickname` 会抛 404
   */
  async resolveFreshByNickname(
    nickname: string,
  ): Promise<{ id: string; name: string }> {
    const info = await this.pubgApi.getPlayerByNickname(nickname);
    // 写入口统一到 NicknameService：users 记最新、history 记历史
    await this.nicknameService.record(info.id, info.name);
    return info;
  }

  /**
   * 通过用户 ID 获取用户信息
   *
   * 功能说明：
   * - 优先从数据库缓存读取（1天内有效）
   * - 缓存过期时调用 API 获取最新信息
   * - 更新数据库中的昵称
   *
   * @param userId - 用户 ID
   * @returns 用户信息，包含用户 ID 和昵称
   */
  async getUserById(userId: string): Promise<{ id: string; name: string }> {
    try {
      // 1. 尝试从数据库获取
      let user = await this.prisma.client.user.findFirst({
        where: { pubgId: userId },
      });

      if (user) {
        // 2. 检查用户信息是否需要更新（超过 1 天）
        const shouldUpdate = this.shouldUpdateUser(user.updatedAt);
        if (shouldUpdate) {
          try {
            // 3. 调用 API 获取最新信息
            const latestUserInfo = await this.pubgApi.getPlayerById(userId);

            // 4. 记一次当前昵称（统一走 NicknameService：users 是当前名权威，history 追加）
            await this.nicknameService.record(userId, latestUserInfo.name);
            user = { ...user, nickname: latestUserInfo.name };
          } catch (error) {
            // API 调用失败，返回数据库中的记录
            this.logger.warn(
              `Failed to update user info, using cached data:`,
              error,
            );
          }
        }

        return { id: user.pubgId, name: user.nickname };
      }

      // 6. 数据库未命中，调用 API
      const userInfo = await this.pubgApi.getPlayerById(userId);

      // 7. 落库：users 记当前名 + history 追加（isCurrent 早已删除）
      await this.nicknameService.record(userInfo.id, userInfo.name);

      return userInfo;
    } catch (error) {
      this.logger.error(`Error getting user by ID ${userId}:`, error);
      throw error;
    }
  }

  /**
   * 根据昵称获取用户 ID（仅查询数据库）
   *
   * 功能说明：
   * - 仅查询本地数据库，不调用 API
   * - 适用于只需要用户 ID 的场景
   *
   * @param nickname - 用户昵称
   * @returns 用户 ID，未找到时返回 null
   */
  async getUserIdByNickname(nickname: string): Promise<string | null> {
    const user = await this.prisma.client.user.findFirst({
      where: { nickname },
      select: { pubgId: true },
    });
    return user?.pubgId ?? null;
  }

  // ============================================================
  // 公开 API - 用户管理
  // ============================================================

  /**
   * 创建或更新用户信息 —— **已并入 `NicknameService.record()`**。
   *
   * 保留这个方法只为兼容可能的外部脚本（仓库内已无调用方）。
   * 不要让新代码直接调它：只写 `users` 会让昵称出现「两份、互相不一致」，
   * 统一入口是 `NicknameService.record()`（users 记最新 + history 追加）。
   *
   * @deprecated 用 `nicknameService.record(id, name)`
   */
  async createOrUpdateUser(userInfo: { id: string; name: string }) {
    await this.nicknameService.record(userInfo.id, userInfo.name);
    return this.prisma.client.user.findUnique({ where: { pubgId: userInfo.id } });
  }

  /**
   * 根据昵称查询用户（返回完整用户记录）
   *
   * 功能说明：
   * - 直接查询数据库，不调用 API
   * - 返回完整的用户记录，包含所有字段
   *
   * @param nickname - 用户昵称
   * @returns 用户记录，未找到时返回 null
   */
  async findUserByNickname(nickname: string) {
    return this.prisma.client.user.findFirst({
      where: { nickname },
    });
  }

  /**
   * 删除用户
   *
   * 功能说明：
   * - 根据用户 ID 删除用户记录
   *
   * @param pubgId - PUBG 用户 ID
   */
  async deleteUser(pubgId: string) {
    return this.prisma.client.user.delete({ where: { pubgId } });
  }

  /**
   * 更新用户昵称 —— **已删除（2026-12-16）**。
   *
   * 原来这里直接 `prisma.user.update({ nickname })`，只改 `users` 不写
   * `nickname_history`，等于绕过「users.nickname = 历史里 lastSeenAt 最大的名字」
   * 这条不变量。仓库内无调用方，保留它只会让人以为可以这么改。
   *
   * 改昵称一律走 `NicknameService.record()` / `recordMany()`。
   */

  // ============================================================
  // 私有方法 - 缓存管理
  // ============================================================

  /**
   * 检查用户信息是否需要更新
   *
   * 功能说明：
   * - 判断上次更新时间是否超过缓存过期时间（1天）
   *
   * @param lastUpdated - 最后更新时间
   * @returns 是否需要更新
   */
  private shouldUpdateUser(lastUpdated: Date): boolean {
    return Date.now() - lastUpdated.getTime() > USER_CACHE_EXPIRY_MS;
  }
}
