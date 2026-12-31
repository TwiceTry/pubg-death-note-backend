import { Injectable } from '@nestjs/common';
import { Analyzer } from '../../analyzer.registry';
import type {
  MatchAnalysisContext,
  MatchAnalyzer,
} from '../../analyzer.interface';
import { MapDeathsService } from './map-deaths.service';

/**
 * 地图死亡记录（可选插件）。
 *
 * 提取每场所有死亡事件的位置，写 `map_death_events` 表；数据页把点标记到
 * 高清地图上。可以像其它非 core 插件一样在「插件」页全局关闭，或作为
 * `stage_run` 定时补跑（幂等，重跑同一场结果一致）。
 *
 * `needsTelemetry: false`：正常每场管线里直接用已经加载的遥测；独立重跑时
 * 不强制读 30MB 遥测，优先读 ~150KB 的 2D 回放，没有回放再回退遥测文件。
 */
@Analyzer()
@Injectable()
export class MapDeathsAnalyzer implements MatchAnalyzer {
  readonly name = 'map_deaths';
  readonly label = '地图死亡记录';
  readonly description =
    '提取每场死亡位置（遥测 / 2D 回放），在高清地图上标出所有死亡点';
  // 用户端也有独立 tab：/n/:nickname/map
  readonly clientTab = {
    key: 'map_deaths',
    label: '死亡地图',
    order: 15,
  } as const;
  readonly order = 15;
  readonly needsTelemetry = false;
  readonly summary = 'none' as const;
  readonly schedulable = true;
  readonly outputScope = 'global' as const;
  readonly tables = ['map_death_events'];
  readonly costPerMatch = 0.08;

  constructor(private readonly service: MapDeathsService) {}

  async analyze(ctx: MatchAnalysisContext): Promise<{
    deaths: number;
    source: 'telemetry' | 'replay' | 'none';
  }> {
    return this.service.analyzeMatch(ctx);
  }

  async purge(): Promise<number> {
    return this.service.purge();
  }
}
