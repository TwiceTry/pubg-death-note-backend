// src/sniping/sniping.interfaces.ts
//
// PUBG 遥测事件的"最小必要结构"。
// 官方遥测字段非常多且随版本变动，这里只声明行为分析用到的字段，
// 其余字段一律忽略（保持宽松类型，避免版本升级导致编译失败）。

export interface ITelemetryCharacter {
  name?: string;
  accountId?: string;
  teamId?: number;
  health?: number;
  isInVehicle?: boolean;
  isDBNO?: boolean;
  type?: string; // user | monster(AI)
  location?: { x: number; y: number; z: number };
}

export interface ITelemetryDamageInfo {
  damageReason?: string;
  damageTypeCategory?: string;
  damageCauserName?: string;
  distance?: number;
}

export interface ISnipingTelemetryEvent {
  _T: string;
  _D?: string;

  // LogMatchStart
  characters?: Array<{ character?: ITelemetryCharacter }>;

  // LogPlayerPosition / LogParachuteLanding / LogVehicleRide / LogVehicleLeave
  character?: ITelemetryCharacter;
  vehicle?: { vehicleType?: string } | null;

  // LogPlayerTakeDamage
  attacker?: ITelemetryCharacter;
  victim?: ITelemetryCharacter;
  damage?: number;
  damageTypeCategory?: string;
  damageCauserName?: string;
  attackId?: number;

  // LogPlayerKillV2
  killer?: ITelemetryCharacter;
  /** 自杀/掉线退出时为 true（两者遥测里长得一样） */
  isSuicide?: boolean;
  /** LogPlayerLogout 的登出者 */
  accountId?: string;
  /** 自杀时手里拿的武器（非空 = 真用武器自杀，区别于掉线） */
  victimWeapon?: string | null;
  killerDamageInfo?: ITelemetryDamageInfo;

  // LogGameStatePeriodic
  gameState?: {
    elapsedTime?: number;
    numAlivePlayers?: number;
    safetyZonePosition?: { x: number; y: number; z: number };
    safetyZoneRadius?: number;
  };
}

/** match-data/*.json 的结构（只声明用得到的部分） */
export interface IMatchDataFile {
  data?: {
    attributes?: { createdAt?: string; mapName?: string; gameMode?: string };
  };
  included?: Array<{
    type: string;
    id: string;
    attributes?: {
      stats?: {
        name?: string;
        playerId?: string;
        teamId?: number;
        killPlace?: number;
        kills?: number;
        damageDealt?: number;
      };
      won?: string | boolean;
    };
    relationships?: {
      participants?: { data?: Array<{ type: string; id: string }> };
    };
  }>;
}
