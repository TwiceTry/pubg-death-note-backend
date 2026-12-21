import {
  PUBG_DEFAULT_SHARD_FALLBACK,
  PUBG_SHARDS,
  type PubgShard,
} from '../api-client/constants';

/**
 * 同族区服：PC（steam ↔ kakao）、主机（psn ↔ xbox）。
 *
 * 官方接口按「族」生效：同一 PC 账号用 steam / kakao 都能查到同一条玩家记录，
 * 但**对局只属于一个区服**（另一边 matches 为空）。所以「查得到但 0 场」时，
 * 要试同族另一个 shard 才知道对局在哪边。
 */
export const SHARD_SIBLING: Record<PubgShard, PubgShard> = {
  steam: 'kakao',
  kakao: 'steam',
  psn: 'xbox',
  xbox: 'psn',
};

/** 是否合法区服 */
export function isShard(v: unknown): v is PubgShard {
  return (
    typeof v === 'string' && (PUBG_SHARDS as readonly string[]).includes(v)
  );
}

/** 同族另一个 shard；非法/缺省返回 undefined */
export function siblingShard(shard?: string | null): PubgShard | undefined {
  if (!isShard(shard)) return undefined;
  return SHARD_SIBLING[shard];
}

/** 一个 shard 的「族」（PC / 主机），用于展示与候选过滤 */
export function shardFamily(shard?: string | null): 'pc' | 'console' | null {
  if (shard === 'steam' || shard === 'kakao') return 'pc';
  if (shard === 'psn' || shard === 'xbox') return 'console';
  return null;
}

/** 缺省区服（未指定时） */
export function defaultShard(): PubgShard {
  return PUBG_DEFAULT_SHARD_FALLBACK;
}
