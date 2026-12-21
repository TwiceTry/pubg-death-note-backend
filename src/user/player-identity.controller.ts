import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
} from '@nestjs/common';
import { PlayerIdentityService } from './player-identity.service';
import { successResponse } from '../common/api-response';

/**
 * 玩家标识：昵称 ↔ pubgId 的翻译接口。
 *
 * 路径 `/api/v1/players/*` —— **不带 `pubg/` 前缀**：这是公共只读接口，与
 * `/api/v1/death-note/*`、`/api/v1/sniping/*` 同级；`/api/v1/pubg/*` 是管理端专用。
 * 客户端（小程序 / H5）也要用它，不能要求 admin token。
 *
 * **公开只读**（不加 admin 鉴权）：客户端（小程序/web 分享链接）也要用它
 * 把 URL 里的昵称换成 pubgId，否则每个读接口都得自己解析一遍。
 * 只查本地库、无写操作、无敏感字段。
 *
 * ## 分工（见 `docs/player-identity.md`）
 *
 * | 位置 | 用什么 |
 * |---|---|
 * | URL / 页面文案 / 日志 / 报错 | **昵称**（人看得懂） |
 * | 请求参数 / 存储 / 关联键 | **pubgId**（稳定、唯一） |
 *
 * 所以前端拿到 URL 里的昵称后，**先调 `/resolve` 换成 pubgId**，
 * 之后所有业务请求都用 pubgId；要显示名字时用 `/names` 批量换回来
 * （业务接口的响应里通常已经带了 `nickname`，多数场景不需要额外调）。
 */
@Controller('players')
export class PlayerIdentityController {
  constructor(private readonly identity: PlayerIdentityService) {}

  /**
   * 昵称 → 玩家（入口解析）。
   *
   * `GET /api/v1/players/resolve?nickname=TGLTN&shard=steam`
   *
   * 命中当前名返回 `matchedBy: 'current'`；命中曾用名返回 `'history'`
   * （前端据此把 URL 换成本名，老链接不会 404）；同名多人返回 `candidates`。
   */
  @Get('resolve')
  async resolve(
    @Query('nickname') nickname: string,
    @Query('shard') shard?: string,
    @Query('scene') scene?: string,
  ): Promise<Record<string, any>> {
    // scene：应用场景（death-note / sniping）。用于昵称被复用时按「谁在这个
    // 场景有数据」消歧；给不出唯一结果时返回 candidates 交给用户选。
    const r = await this.identity.resolve(
      nickname,
      shard,
      scene === 'sniping' || scene === 'death-note' ? scene : undefined,
    );
    if (r.player) {
      const msg =
        r.player.matchedBy === 'history'
          ? `「${nickname}」是曾用名，现在叫「${r.player.nickname}」`
          : `已找到「${r.player.nickname}」`;
      return successResponse(r.player, msg);
    }
    return successResponse(
      { ambiguous: true, candidates: r.candidates },
      `「${nickname}」对应 ${r.candidates?.length ?? 0} 个玩家（当前名 / 曾用名重名），请从候选里选`,
    );
  }

  /**
   * pubgId → 昵称（批量，展示用）。
   *
   * `POST /api/v1/players/names`
   * ```json
   * { "ids": ["account.aaa", "account.bbb"] }
   * → { "items": { "account.aaa": { "nickname": "A", "shardId": "steam" } } }
   * ```
   *
   * 只查本地库。返回的 `items` 里没有某个 id = 库里没这个账号，前端自行降级。
   */
  @Post('names')
  @HttpCode(HttpStatus.OK)
  async names(@Body('ids') ids?: string[]): Promise<Record<string, any>> {
    const list = Array.isArray(ids) ? ids : [];
    if (!list.length)
      return successResponse({ items: {} }, '没有需要解析的 id');
    if (list.length > PlayerIdentityService.MAX_NAMES) {
      return successResponse(
        { items: {} },
        `一次最多 ${PlayerIdentityService.MAX_NAMES} 个 id（收到 ${list.length} 个）`,
      );
    }

    const map = await this.identity.namesByIds(list);
    const items: Record<string, { nickname: string; shardId: string | null }> =
      {};
    for (const [id, v] of map) items[id] = v;
    return successResponse(
      { items, missing: list.filter((id) => !map.has(id)) },
      `已解析 ${map.size} / ${list.length} 个`,
    );
  }
}
