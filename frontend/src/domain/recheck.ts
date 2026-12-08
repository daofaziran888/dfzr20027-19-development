/**
 * 风险复查分拨领域模块（工作台测试约定入口）。
 *
 * 业务规则的唯一实现是移动值班台静态资源里的框架无关 ESM 核心：
 * `public/desk/recheck-core.js`，由 `/desk/recheck.html` 页面与
 * `tests/recheck.test.ts` 共同使用，避免浏览器与测试两套逻辑。
 * 这里仅做再导出，方便 `src/domain/<模块>.ts` 风格的引用与未来类型补全。
 */
// @ts-ignore - 静态 JS 核心未携带 .d.ts，运行时与 vitest 均直接加载该 ESM
export * from '../../public/desk/recheck-core.js'
