import { Injectable, OnModuleInit } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';

export interface GameDataI18n {
  /** 地图 id → 中文名 */
  maps: Record<string, string>;
  /** 模式原值 → 中文全称（含 FPP / 街机 / 竞技等变体） */
  gameModes: Record<string, string>;
  /** 武器 / 载具 / 爆炸物 id → 中文名 */
  weapons: Record<string, string>;
  /** 队伍规模：solo / duo / squad */
  teams: Record<string, string>;
  /** 对局类型：official / competitive / event / ... */
  matchTypes: Record<string, string>;
  /** 模式归类：战术竞技 / 团队竞技 / 僵尸 / 竞技场 / 特殊玩法 */
  modeKinds: Record<string, string>;
}

@Injectable()
export class GameDataI18nService implements OnModuleInit {
  private i18nData: GameDataI18n | null = null;

  onModuleInit() {
    const filePath = join(__dirname, 'game-data-i18n.json');
    const raw = readFileSync(filePath, 'utf-8');
    this.i18nData = JSON.parse(raw);
  }

  getI18nData(): GameDataI18n {
    return this.i18nData!;
  }

  translateMap(mapId: string): string {
    return this.i18nData?.maps[mapId] || mapId;
  }

  translateGameMode(modeId: string): string {
    return this.i18nData?.gameModes[modeId] || modeId;
  }

  translateWeapon(weaponId: string): string {
    return this.i18nData?.weapons[weaponId] || weaponId;
  }

  /** 模式归类；未收录返回空串（调用方自行决定兜底文案） */
  modeKind(modeId: string): string {
    return this.i18nData?.modeKinds?.[modeId] || '';
  }
}
