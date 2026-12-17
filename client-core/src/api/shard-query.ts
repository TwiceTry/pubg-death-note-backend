import { useSessionStore } from '../stores/session';

const SHARDS = ['steam', 'kakao', 'psn', 'xbox'];

/**
 * 给读接口路径追加 `?shard=`。
 *
 * 为什么在 api 层拼而不是每个页面传：区服是「当前会话玩家」的属性，
 * 与昵称同源（`session`）。页面只关心昵称，多传一个参数容易漏。
 *
 * 服务端当前只把 shard 用于「跨区同名消歧」（现存数据全部是 steam）；
 * 传了不影响结果，但分享链接/日志里能看出这条数据属于哪个区服。
 */
export function withShard(path: string): string {
  let shard = '';
  try {
    shard = useSessionStore().shard;
  } catch {
    /* pinia 未初始化（测试/工具）时当作未指定 */
  }
  if (!shard || !SHARDS.includes(shard)) return path;
  return `${path}${path.includes('?') ? '&' : '?'}shard=${encodeURIComponent(shard)}`;
}