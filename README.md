# 防汛装备检查记录助手

检查员在现场记录防汛装备存储状态、缺损情况与调用记录，支持离线数据恢复。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 装备仓库 | `warehouse` | 仓库 | 仓库名称、所在地址、负责人 |
| 沙袋登记 | `sandbag` | 沙袋 | 仓库编号、规格、总数 |
| 水泵管理 | `pump` | 水泵 | 设备编号、型号、功率 |
| 救生衣管理 | `lifejacket` | 救生衣 | 仓库编号、规格型号、现有数量 |
| 发电机组 | `generator` | 发电机组 | 设备编号、功率、存放位置 |
| 照明设备 | `light` | 照明设备 | 设备编号、类型、存放位置 |
| 帐篷物资 | `tent` | 帐篷 | 仓库编号、帐篷类型、现有数量 |
| 检查点位 | `point` | 检查点 | 点位编号、点位名称、所属河段 |
| 巡检记录 | `patrol` | 巡检日志 | 点位编号、检查日期、检查员 |
| 缺损登记 | `damage` | 缺损记录 | 装备类型、缺损数量、缺损原因 |
| 装备调用 | `apply` | 调用申请 | 调用装备、调用数量、调用目的 |
| 归还登记 | `giveback` | 归还记录 | 调用编号、归还数量、损耗数量 |
| 气象预警 | `warn` | 预警信息 | 预警类型、预警等级、发布时间 |
| 演练记录 | `drill` | 演练记录 | 演练日期、演练地点、参与人员 |
| 应急通讯 | `contact` | 通讯录 | 姓名、单位、职务 |
| 车辆管理 | `vehicle` | 应急车辆 | 车牌号、车辆类型、载重 |
| 医疗装备 | `medicine` | 医疗装备 | 装备名称、规格、现有数量 |
| 值班安排 | `duty` | 值班表 | 值班日期、班次、值班人员 |
| 离线草稿 | `draft` | 草稿记录 | 点位编号、创建时间、数据内容 |
| 导出报告 | `export` | 巡检报告 | 报告名称、报告周期、生成日期 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `flood-control-patrol:entries` 这一项，或调用 `resetModule(模块)`。

## 工作台使用

移动入口 /desk/index.html。使用 HTTPS 或 localhost 首次在线打开。草稿存于 localStorage，确认的日志存于 IndexedDB。支持定位、离线重开及 JSON 导出，数据按设备及站点保留。

## 移动值班台 · 汛期风险复查分拨（/desk/recheck.html）

在移动值班台首页（/desk/index.html）点击「风险复查分拨 · 按河段挑选点位」进入
`/desk/recheck.html`，把队长逐个打电话的复查组织成「按河段挑选点位 → 分拨复查 → 双机回执核对」：

- **按河段挑选点位**：内置北江干流城区段（P1/PT-BJ-01 北江大桥下游左岸·何涛）、
  东湖支流（P2/PT-DH-03 东湖排涝站·陈水根，高风险）、新城区排洪渠（P3/PT-XC-05 新城区泵站·周小军）。
  河段可上移/下移调整优先级并留痕；勾选点位后可「分拨选中（同批）」，每张点位卡也可
  「独立发出该点」（P3 不必随整批）。
- **点位三要素各自保留**：队员（可改派）、险情来源/风险依据（引用气象预警、异常巡检、
  缺损登记、离线草稿等既有记录的编号与依据）、接班进度（待分拨 → 待接 → 预览未领 →
  已领取 → 复查已提交 → 已核收，由回执链派生）。
- **真领与预览严格区分**：「打开预览」只写 `preview` 事件，不产生领取、不转移复查责任、
  不计入实际走点，后续办理提示「必须真领」；「确认领取（真领）」写 `claim` 回执后，
  才出现现场复查填写与「提交复查回执（实际走点）」，责任归领取队员。
- **接班清单恢复不冲确认**：「恢复接班清单」按回执 `receiptId` 幂等合并（不是整表覆盖），
  P1 按旧班的领取/走点/核收确认在恢复旧清单后仍保留；恢复日志与快照分开存放。
- **两部手机交换与重交**：每台手机有独立设备号；「导出本机回执包 / 导出接班清单」生成 JSON，
  另一部手机用「导入回执包 / 清单」（文件或粘贴文本）合并。「重交同一批回执」生成批次回执；
  P2 卡片上的「重交 P2 单点回执」导出该点领取回执。同一回执重复导入按 `receiptId` 去重。
- **核对面板**：`reconcile()` 输出每点进度、实际走点人、复查责任归属与每点采用的风险依据，
  以及队员走点汇总、回执台账和 8 项场景不变量；页面内嵌机器可读 JSON
  （`#recheck-report`，`data-testid="recheck-report"`）。

实现与测试：

```text
frontend/public/desk/recheck-core.js   框架无关领域核心（回执归约/合并/恢复/核对/存储工厂）
frontend/public/desk/recheck.js        移动页面控制器（渲染与事件）
frontend/public/desk/recheck.html      页面结构（data-testid 钩子齐全）
frontend/public/desk/recheck.css       页面样式
frontend/src/domain/recheck.ts         面向 src/domain 测试约定的再导出门面
frontend/tests/recheck.test.ts         P1/P2/P3 双机场景的 vitest 规格（18 例）
```

页面数据键：`flood-control-patrol:recheck-desk:v1`（状态）、
`flood-control-patrol:recheck-device:v1`（设备身份）、
`flood-control-patrol:recheck-handover:v1`（最近接班清单快照）。
页面暴露 `window.Recheck = { store, core }` 供自动化脚本调用；
URL 支持 `?seed=scenario` 一键载入队长 A 机题述场景，
`?device-id=...&device-name=...&role=member` 指定另一部手机身份。

