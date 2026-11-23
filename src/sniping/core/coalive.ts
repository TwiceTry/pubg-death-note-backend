// research/sniping/src/coalive.ts
//
// 共同存活期（改动 8）+ 零时延对照（改动 1，已证伪）+ 局部行为判据（改动 10）。
//
// ── 改动 8：为什么必须用"共同存活期" ─────────────────────────────────────
// Cairns & Schwager (1987) Table II：只有"配对双方每个采样点都被定位"时，
// Half-Weight / Simple Ratio / Square Root 三者才相等，分母退化为总采样数。
// Whitaker et al. (2006) §6.4：SCCS 最关键的假设是"事件不改变后续暴露概率"，
// 最极端的失效情形是死亡 —— 死了就无法再暴露。
// → 分子分母必须放进同一个时钟：以目标采样时刻为钟，只在双方都在场时计数。
//
// ── 改动 1：零时延对照（结论：在 PUBG 里不适用）─────────────────────────
// Andersson et al. (2008)：跟随 = d(τ)=‖x_F(t)−x_L(t−τ)‖ 明显小于 d(0)。
// 实测 16 名候选人平均滞后比中位 1.63、最小 1.00 → **无人满足**。
// 原因：车辆/动物是"沿同一路径落后几十米"，而 PUBG 的狙击是"同时刻共处"。
// 因此滞后比只作为**描述性指标**保留，不做门槛。
//
// ── 改动 10：局部行为判据（FPS 里真正的"故意"指纹）──────────────────────
// 中文硕论（何硙卓）批评前人"没有区别对待停留、变速等局部行为，
// 导致一些别有用心的追逐行为反而没有被有效发现"。对应三种可算的量：
//   ① 停留：在目标 150m 内、自身几乎不动（<1.5 m/s）持续 ≥20s —— 蹲守
//   ② 变速：朝目标的最大接近速度（m/s）—— 突然发力贴上
//   ③ 转向响应：目标急转后 10~30s 内嫌疑人也急转 —— 转向耦合
// 这三条都与"偶遇"不相容：路人不会守在陌生人旁边，也不会跟着他拐弯。

import { MatchSignals, PosSample } from './types';
import { SNIPING } from './constants';

export interface SpecSig {
  targetSec: number;
  othersSec: number;
  /** 单个邻居里的最大共处时长（top1 的对照量；离线调参必需） */
  maxOtherSec: number;
  neighbours: number;
  top1: boolean;
  /**
   * 目标在「他关注的所有人」中的排名（1 = 最关注目标）。
   * top1 === (targetRank === 1)。注意方向：是"他盯着目标"，不是"目标盯着他"。
   */
  targetRank: number;

  d0Median: number | null;
  dLagBest: number | null;
  lagTau: number | null;
  lagRatio: number | null;
  lagPass: boolean;

  // ---- 改动 10：局部行为 ----
  /** 蹲守累计时长（秒）：150m 内且自身 <1.5m/s */
  dwellSec: number;
  /** 蹲守片段数（每段 ≥20s 记 1） */
  dwellEpisodes: number;
  /**
   * 蹲守的局内归一化份额：
   *   对目标的蹲守秒数 / 他对所有邻居的蹲守秒数之和
   * 与 top1 同理——必须与全场比，否则会被"圈缩 + 全员聚集"淹没
   * （实测未归一化时无区分度：嫌疑人 46s/场 vs 正常对照 44s/场）。
   */
  dwellShare: number | null;
  /** 朝目标的最大接近速度（m/s） */
  closingMax: number;
  /** 远距离移动时"朝向目标"的比例（距离 >150m 且自身速度 ≥2m/s） */
  towardRate: number | null;
  /** 目标急转后 10~30s 内嫌疑人也急转的次数 */
  turnFollow: number;
  /**
   * 改动 3：把"距离缩短"分解为两方的贡献（米），而不是比较两个时刻的不同距离。
   * 对每一步 d=|S−V|，取单位向量 u=(S−V)/d：
   *   嫌疑人贡献 c_S = (ΔS·u)/dt     （他朝目标移动了多少）
   *   目标贡献   c_V = −(ΔV·u)/dt    （目标朝他移动了多少）
   * 只有在该步确实在"接近"（−Δd/dt > 2 m/s）时才累加正贡献。
   */
  closeBySuspect: number;
  closeByTarget: number;
  /** 嫌疑人在共同存活期内的总移动里程（米） */
  suspectMoved: number;
  /** 目标在同一窗口内的总移动里程（米） */
  targetMoved: number;
}

const toM = (a: PosSample, b: PosSample): number =>
  Math.hypot(a.x - b.x, a.y - b.y) / 100;

/**
 * 两点距离的平方（单位 cm²），**不开方**。
 *
 * 用于「是否在 X 米以内」这类**只做比较**的场景。原先用 `toM(a,b) <= nearM`，
 * 每次都要 `Math.hypot` —— 它内部要处理中间结果溢出，比纯乘法慢一个数量级。
 *
 * 坐标单位是厘米，所以 `dist2 <= (meters * 100)²` 与 `toM <= meters` 等价。
 *
 * 注意：这里刻意不用 `Math.hypot`，也不用 `Math.sqrt`。比较大小不需要开方。
 */
const dist2 = (a: PosSample, b: PosSample): number => {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
};

/** 米 → 厘米的平方阈值，避免每次乘法。 */
const meterSqToCmSq = (m: number): number => m * 100 * (m * 100);

function nearest(
  list: PosSample[],
  times: number[],
  t: number,
  tol: number,
): PosSample | null {
  if (!list || !list.length) return null;
  let lo = 0;
  let hi = list.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  let best: PosSample | null = null;
  let diff = Infinity;
  for (const i of [lo - 1, lo, lo + 1]) {
    const c = list[i];
    if (!c) continue;
    const d = Math.abs(times[i] - t);
    if (d < diff) {
      diff = d;
      best = c;
    }
  }
  return best && diff <= tol ? best : null;
}

const median = (arr: number[]): number | null => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export const LAG_TAUS = [10, 20, 30, 45] as const;

/** 局部行为判据的阈值（集中在此，便于做敏感性分析） */
export const INTENT = {
  /** 蹲守判定：距目标 <= 该值（米） */
  DWELL_NEAR_M: 150,
  /** 蹲守判定：自身速度 <= 该值（m/s） */
  DWELL_MAX_SPEED: 1.5,
  /** 蹲守片段最短时长（秒） */
  DWELL_MIN_SEC: 20,
  /** "朝目标移动"的最低自身速度（m/s） */
  TOWARD_MIN_SPEED: 2,
  /** "朝目标移动"的起始距离下限（米），排除贴身缠斗 */
  TOWARD_MIN_DIST_M: 150,
  /** 朝向与目标方向的夹角余弦阈值（cos60°） */
  TOWARD_COS: 0.5,
  /** 目标"急转"的角度阈值（度） */
  TURN_TARGET_DEG: 60,
  /** 嫌疑人"响应转向"的角度阈值（度） */
  TURN_SUSPECT_DEG: 45,
  /** 转向响应的滞后窗口（秒） */
  TURN_LAG_MIN: 10,
  TURN_LAG_MAX: 30,
  /** 接近速度的合理上限（m/s）：跑步约 10，载具约 30，再高就是跳伞/跳变伪影 */
  CLOSING_MAX_PLAUSIBLE: 35,
  /** 单步位移的合理上限（米）：10 秒最多跑 300m */
  STEP_MAX_PLAUSIBLE_M: 300,
} as const;

export interface CoAliveOptions {
  tolMs?: number;
  nearM?: number;
  lagRatioMax?: number;
  lagDistMaxM?: number;
}

interface Acc {
  tSec: number;
  perU: Map<string, number>;
  /** 每个邻居的"蹲守"秒数（局内归一化的分母） */
  perUDwell: Map<string, number>;
  d0: number[];
  dLag: Map<number, number[]>;
  // 局部行为
  lastPos: PosSample | null;
  /** 上一步的位置（与 prevDist 同一时刻），用于分解距离变化 */
  prevPos: PosSample | null;
  lastHeading: { x: number; y: number } | null;
  prevDist: number | null;
  dwellAcc: number;
  dwellSec: number;
  dwellEp: number;
  closingMax: number;
  closeBySuspect: number;
  closeByTarget: number;
  moved: number;
  towardN: number;
  towardHit: number;
  turnFollow: number;
}

/** 计算单位向量；退化时返回 null */
function unit(dx: number, dy: number): { x: number; y: number } | null {
  const n = Math.hypot(dx, dy);
  if (n < 1e-6) return null;
  return { x: dx / n, y: dy / n };
}

export function computeCoAliveSpec(
  signals: MatchSignals,
  targetId: string,
  opts: CoAliveOptions = {},
): Map<string, SpecSig> {
  const out = new Map<string, SpecSig>();
  const tol = opts.tolMs ?? 6000;
  const nearM = opts.nearM ?? SNIPING.NEAR_M;
  const lagRatioMax = opts.lagRatioMax ?? 0.5;
  const lagDistMaxM = opts.lagDistMaxM ?? 100;

  // 两个「距离阈值」的平方形式，供内层比较用（原本每次都 Math.hypot）
  const near2 = meterSqToCmSq(nearM);
  const dwellNear2 = meterSqToCmSq(INTENT.DWELL_NEAR_M);

  const vSeries = signals.positions.get(targetId);
  if (!vSeries || vSeries.length < 5) return out;
  const vTimes = vSeries.map((p) => p.t);
  const vTeam = signals.teams.get(targetId) ?? null;

  const others: string[] = [];
  const oSeries = new Map<string, PosSample[]>();
  const oTimes = new Map<string, number[]>();
  for (const [pid, list] of signals.positions) {
    if (pid === targetId) continue;
    if (pid.toLowerCase().startsWith('ai.')) continue;
    if (vTeam !== null && signals.teams.get(pid) === vTeam) continue;
    if (list.length < 3) continue;
    others.push(pid);
    oSeries.set(pid, list);
    oTimes.set(
      pid,
      list.map((p) => p.t),
    );
  }
  if (!others.length) return out;

  const acc = new Map<string, Acc>();
  for (const pid of others) {
    acc.set(pid, {
      tSec: 0,
      perU: new Map(),
      perUDwell: new Map(),
      d0: [],
      dLag: new Map(),
      lastPos: null,
      prevPos: null,
      lastHeading: null,
      prevDist: null,
      dwellAcc: 0,
      dwellSec: 0,
      dwellEp: 0,
      closingMax: 0,
      closeBySuspect: 0,
      closeByTarget: 0,
      moved: 0,
      towardN: 0,
      towardHit: 0,
      turnFollow: 0,
    });
  }

  // 目标的滚动机头与转向时刻（用于转向响应）
  let vLastPos: PosSample | null = null;
  let vLastHeading: { x: number; y: number } | null = null;
  const targetTurns: number[] = [];
  /** 目标在整局内的总移动里程（共同存活窗口近似为全部，用于归一化） */
  let targetMovedTotal = 0;
  const closeDwell = (a: Acc) => {
    if (a.dwellAcc >= INTENT.DWELL_MIN_SEC) {
      a.dwellEp += 1;
      a.dwellSec += a.dwellAcc;
    }
    a.dwellAcc = 0;
  };

  for (let k = 0; k < vSeries.length; k++) {
    const t = vTimes[k];
    const vNow = vSeries[k];
    const dt = k === 0 ? 0 : Math.min((t - vTimes[k - 1]) / 1000, 20);

    // 目标heading与急转检测
    if (vLastPos && dt > 0) {
      const sp = toM(vNow, vLastPos) / dt;
      const h = unit(vNow.x - vLastPos.x, vNow.y - vLastPos.y);
      if (h && sp >= INTENT.TOWARD_MIN_SPEED && vLastHeading) {
        const cos = h.x * vLastHeading.x + h.y * vLastHeading.y;
        const deg = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
        if (deg >= INTENT.TURN_TARGET_DEG) targetTurns.push(t);
      }
      if (h) vLastHeading = h;
    }
    const vPrevPos = vLastPos; // 反向接近计算要用"上一刻的目标位置"
    vLastPos = vNow;
    if (vPrevPos) {
      const vm = toM(vNow, vPrevPos);
      if (vm <= INTENT.STEP_MAX_PLAUSIBLE_M) targetMovedTotal += vm;
    }
    // 只保留近 60s 的转向记录
    while (targetTurns.length && t - targetTurns[0] > 60_000)
      targetTurns.shift();

    const present: Array<{ pid: string; pos: PosSample }> = [];
    for (const pid of others) {
      const p = nearest(
        oSeries.get(pid) as PosSample[],
        oTimes.get(pid) as number[],
        t,
        tol,
      );
      if (p) present.push({ pid, pos: p });
    }

    for (const { pid, pos } of present) {
      const a = acc.get(pid) as Acc;
      const dT = toM(pos, vNow);
      a.d0.push(dT);
      if (dt > 0 && dT <= nearM) {
        a.tSec += dt;
        a.perU.set(targetId, (a.perU.get(targetId) || 0) + dt);
      }

      // ## 提前算「是否蹲守」
      //
      // 它只依赖 `pid` 自己的历史位置，**与比较对象（uid）无关** ——
      // 所以原本放在后面的判断可以提到两两比较之前，从而把
      // 原本两次「遍历 present」合并成一次。
      //
      // 原来：对每个 pid 遍历所有 uid 两次（一次算 perU，一次算 perUDwell）。
      // 现在：遍历一次，同时判断两个距离阈值 —— 内层迭代次数减半。
      let stepM = 0;
      let speed = 0;
      let stationary = false;
      if (a.lastPos && dt > 0) {
        stepM = toM(pos, a.lastPos);
        speed = stepM / dt;
        stationary = speed < INTENT.DWELL_MAX_SPEED;
      }
      const dwellActive = dt > 0 && stationary;

      // ---- 两两距离：一次遍历同时算 perU 与 perUDwell ----
      //
      // 两个 Map 互不相干，合并后**同一个 key 的累加顺序保持不变**，
      // 所以浮点结果与拆分写法逐位一致（已用 golden test 验证）。
      if (dt > 0 || dwellActive) {
        for (const { pid: uid, pos: upos } of present) {
          if (uid === pid) continue;
          const d2 = dist2(pos, upos);
          if (dt > 0 && d2 <= near2)
            a.perU.set(uid, (a.perU.get(uid) || 0) + dt);
          if (dwellActive && d2 <= dwellNear2) {
            a.perUDwell.set(uid, (a.perUDwell.get(uid) || 0) + dt);
          }
        }
      }

      // ---- 局部行为：速度 / 航向 ----
      if (a.lastPos && dt > 0) {
        if (stepM <= INTENT.STEP_MAX_PLAUSIBLE_M) a.moved += stepM;
        const h = unit(pos.x - a.lastPos.x, pos.y - a.lastPos.y);

        // ① 蹲守（自身几乎不动 + 目标在 150m 内）
        if (dT <= INTENT.DWELL_NEAR_M && stationary) {
          a.dwellAcc += dt;
        } else {
          closeDwell(a);
        }
        // 蹲守的局内归一化分母：同时统计"他对每个邻居蹲守了多久"
        // 注意：present 里只有"其他人"，目标必须单独记，否则份额恒为 0。
        if (stationary) {
          if (dT <= INTENT.DWELL_NEAR_M) {
            a.perUDwell.set(targetId, (a.perUDwell.get(targetId) || 0) + dt);
          }
        }

        // ② 变速：朝目标接近
        // 注意：玩家最大速度约 10 m/s（载具 30），跳伞/位置跳变会产生几百 m/s 的伪影，
        // 所以同时要求"单步位移合理"与"速度上限"。
        if (a.prevDist !== null && a.prevDist > dT) {
          const close = (a.prevDist - dT) / dt;
          if (
            close > a.closingMax &&
            close <= INTENT.CLOSING_MAX_PLAUSIBLE &&
            stepM <= INTENT.STEP_MAX_PLAUSIBLE_M
          ) {
            a.closingMax = close;
          }
        }

        // ③ 朝向目标移动（远距离）
        if (
          h &&
          speed >= INTENT.TOWARD_MIN_SPEED &&
          dT > INTENT.TOWARD_MIN_DIST_M
        ) {
          const dirToTarget = unit(vNow.x - pos.x, vNow.y - pos.y);
          if (dirToTarget) {
            a.towardN += 1;
            if (h.x * dirToTarget.x + h.y * dirToTarget.y >= INTENT.TOWARD_COS)
              a.towardHit += 1;
          }
        }

        // ④ 转向响应：目标在 10~30s 前急转，本步自身也急转
        if (h && a.lastHeading) {
          const cos = h.x * a.lastHeading.x + h.y * a.lastHeading.y;
          const deg =
            (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
          if (deg >= INTENT.TURN_SUSPECT_DEG) {
            const hit = targetTurns.some(
              (tt) =>
                t - tt >= INTENT.TURN_LAG_MIN * 1000 &&
                t - tt <= INTENT.TURN_LAG_MAX * 1000,
            );
            if (hit) a.turnFollow += 1;
          }
        }
        if (h) a.lastHeading = h;
      }

      // ---- 改动 3：谁在缩短距离（把 Δd 分解为两方贡献）----
      if (a.prevPos && vPrevPos && a.prevDist !== null && dt > 0 && dT > 1) {
        const closingRate = (a.prevDist - dT) / dt; // >0 表示在接近
        if (closingRate > 2) {
          const ux = (pos.x - vNow.x) / 100;
          const uy = (pos.y - vNow.y) / 100;
          const norm = Math.hypot(ux, uy) || 1;
          const u = { x: ux / norm, y: uy / norm };
          const dsx = (pos.x - a.prevPos.x) / 100;
          const dsy = (pos.y - a.prevPos.y) / 100;
          const dvx = (vNow.x - vPrevPos.x) / 100;
          const dvy = (vNow.y - vPrevPos.y) / 100;
          // 双方移动幅度都合理时才计入（排除跳伞/跳变）
          if (
            Math.hypot(dsx, dsy) <= INTENT.STEP_MAX_PLAUSIBLE_M &&
            Math.hypot(dvx, dvy) <= INTENT.STEP_MAX_PLAUSIBLE_M
          ) {
            const cS = dsx * u.x + dsy * u.y; // 他朝目标移动的米数
            const cV = -(dvx * u.x + dvy * u.y); // 目标朝他移动的米数
            if (cS > 0) a.closeBySuspect += cS;
            if (cV > 0) a.closeByTarget += cV;
          }
        }
      }
      a.prevPos = pos;

      a.prevDist = dT;
      a.lastPos = pos;
    }

    // 滞后距离
    for (const tau of LAG_TAUS) {
      const vPast = nearest(vSeries, vTimes, t - tau * 1000, tol);
      if (!vPast) continue;
      for (const { pid, pos } of present) {
        const a = acc.get(pid) as Acc;
        const arr = a.dLag.get(tau) || [];
        arr.push(toM(pos, vPast));
        a.dLag.set(tau, arr);
      }
    }
  }

  for (const pid of others) {
    const a = acc.get(pid) as Acc;
    if (!a.d0.length) continue;
    closeDwell(a);

    let othersSec = 0;
    let maxOtherSec = 0;
    for (const [u, v] of a.perU) {
      if (u === targetId) continue;
      othersSec += v;
      if (v > maxOtherSec) maxOtherSec = v;
    }
    const top1 = a.tSec > 0 && a.tSec >= maxOtherSec;
    // 目标在他关注列表中的排名：比他更关注别人的人数 + 1（并列同名次）
    let targetRank = 1;
    for (const [u, v] of a.perU) {
      if (u === targetId) continue;
      if (v > a.tSec) targetRank++;
    }

    const d0Median = median(a.d0);
    let lagTau: number | null = null;
    let dLagBest: number | null = null;
    for (const tau of LAG_TAUS) {
      const m = median(a.dLag.get(tau) || []);
      if (m === null) continue;
      if (dLagBest === null || m < dLagBest) {
        dLagBest = m;
        lagTau = tau;
      }
    }
    const lagRatio =
      d0Median !== null && dLagBest !== null && d0Median > 0
        ? dLagBest / d0Median
        : null;
    const lagPass =
      lagRatio !== null &&
      lagRatio <= lagRatioMax &&
      (dLagBest as number) <= lagDistMaxM;

    let dwellOther = 0;
    for (const [u, v] of a.perUDwell) if (u !== targetId) dwellOther += v;
    const dwellTgt = a.perUDwell.get(targetId) || 0;
    const dwellShare =
      dwellTgt + dwellOther > 0 ? dwellTgt / (dwellTgt + dwellOther) : null;

    out.set(pid, {
      targetSec: a.tSec,
      othersSec,
      maxOtherSec,
      neighbours: a.perU.size,
      top1,
      targetRank,
      d0Median,
      dLagBest,
      lagTau,
      lagRatio,
      lagPass,
      dwellSec: a.dwellSec,
      dwellEpisodes: a.dwellEp,
      dwellShare,
      closingMax: a.closingMax,
      towardRate: a.towardN >= 5 ? a.towardHit / a.towardN : null,
      turnFollow: a.turnFollow,
      closeBySuspect: a.closeBySuspect,
      closeByTarget: a.closeByTarget,
      suspectMoved: a.moved,
      targetMoved: targetMovedTotal,
    });
  }

  return out;
}
