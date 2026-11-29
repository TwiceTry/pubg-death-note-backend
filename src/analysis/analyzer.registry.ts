import type { Type } from '@nestjs/common';
import type { MatchAnalyzer } from './analyzer.interface';

/**
 * 插件（analyzer）的**自登记表**。
 *
 * ## 解决什么问题
 *
 * 以前加一个插件要在 `analysis.module.ts` 改四处：
 *
 * ```ts
 * providers: [
 *   KillEventAnalyzer,
 *   SnipingAnalyzer,                                          // ①
 *   {
 *     provide: MATCH_ANALYZERS,
 *     useFactory: (kills: KillEventAnalyzer, sniping: SnipingAnalyzer) => [  // ② 参数
 *       kills, sniping,                                       // ③ 数组
 *     ],
 *     inject: [KillEventAnalyzer, SnipingAnalyzer],           // ④ inject
 *   },
 * ]
 * ```
 *
 * 而且 **②的参数顺序和④的inject顺序错位不会报错** —— 两个都是 `MatchAnalyzer`，
 * TS 看不出区别，运行时就是 A 拿到了 B 的实例。
 *
 * ## 现在
 *
 * ```ts
 * @Analyzer()
 * @Injectable()
 * export class GunplayAnalyzer implements MatchAnalyzer { ... }
 * ```
 *
 * 加插件只改一处：`providers` 数组加一行（NestJS 的 provider 必须静态声明，
 * 这一行省不掉）。工厂函数自动把所有标了 `@Analyzer()` 的类收进来。
 *
 * ## 为什么用 `ModuleRef` 而不是直接 new
 *
 * analyzer 有构造依赖（`PrismaService` / `KillEventWriterService` …），必须让
 * NestJS 的 DI 容器实例化，不能 `new KillEventAnalyzer()`。
 *
 * ## 顺序问题
 *
 * `getAnalyzerClasses()` 的顺序是「import 顺序」，不可靠。
 * **但不需要可靠** —— runner 按 `order` 字段排，不靠数组顺序。
 */

/** 已登记的插件类。模块级单例，import 时填充。 */
const ANALYZER_CLASSES: Type<MatchAnalyzer>[] = [];

/**
 * 标在 analyzer 类上，让它在 import 时自动进入注册表。
 *
 * 用法：
 *
 * ```ts
 * @Analyzer()
 * @Injectable()
 * export class KillEventAnalyzer implements MatchAnalyzer { ... }
 * ```
 *
 * ⚠️ 只标装饰器还不够 —— 类**必须同时出现在 `analysis.module.ts` 的
 * `providers` 里**，否则 DI 容器里没有它，`ModuleRef.get()` 会抛。
 */
export function Analyzer(): ClassDecorator {
  return (target) => {
    const cls = target as unknown as Type<MatchAnalyzer>;
    // 防止同一个类被标两次（hot reload / 重复 import 的极端情况）
    if (!ANALYZER_CLASSES.includes(cls)) {
      ANALYZER_CLASSES.push(cls);
    }
  };
}

/**
 * 取所有已登记的插件类。
 *
 * 顺序不可靠（import 顺序），别依赖它 —— 用各自的 `order` 字段排。
 */
export function getAnalyzerClasses(): readonly Type<MatchAnalyzer>[] {
  return ANALYZER_CLASSES;
}

/** 测试用：清空注册表。生产代码别调。 */
export function __resetAnalyzerRegistry(): void {
  ANALYZER_CLASSES.length = 0;
}
