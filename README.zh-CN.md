# convergent-save

**按字段声明策略、满足交换律/结合律/幂等（convergent）的本地/云存档合并库——不再整份存档二选一。**

零运行时依赖，TypeScript，ESM，Node ≥ 18 与浏览器可用。

## 它解决的真实 bug

HTML5 游戏本地档与云档同步，常见做法是「保留总分更高的那份」。玩家一旦
**花钱**就出事：云档（旧）5 级、100 金币未花，总分 150；本地档（新）
8 级、花掉 80 金币买装备，总分 100。按总分合并会把玩家打回 5 级、
退回购买、丢掉之后的所有进度。整份 last-write-wins 则是镜像问题：
最后同步的设备静默抹掉另一台设备的进度。

convergent-save 按字段合并：进度取 `max`，金币用 earned/spent 两个
`counter`（G-Counter），成就用 `union`，设置用带 Lamport clock 的
`lww`。所有内置策略满足交换律、结合律、幂等，任意顺序、任意次数
同步（含失败重试）都收敛到同一份存档，不依赖设备时钟。

## 快速上手

```sh
npm install convergent-save
```

```ts
import { defineSchema, mergeSaves, totalCounter } from "convergent-save";

const schema = defineSchema({
  progress: "max",
  coinsEarned: "counter",
  coinsSpent: "counter",   // 余额 = earned - spent
  achievements: "union",
  playerName: "lww",
  history: { type: "appendLog", cap: 100 },
  settings: { type: "nested", schema: { volume: "lww", muted: "lww" } },
});

const merged = mergeSaves(schema, localSave, cloudSave);
const balance = totalCounter(merged.coinsEarned) - totalCounter(merged.coinsSpent);
```

更多内容见英文 [README](README.md) 与[策略指南](docs/strategies.md)；
`examples/html5-game/` 有可直接用 CLI 跑的示例，`demo/index.html`
是单文件离线演示（两份存档可编辑、点 Merge 看逐字段解释）。

## 限制（说实话）

- 不是通用 CRDT：没有操作历史，自由文本等真并发编辑不在范围内。
- `union`/`appendLog` 只增不减，删除要用墓碑或 removed 集合建模。
- 不防作弊：改本地档刷的数值会被忠实保留，重要数据请服务端校验。

## License

MIT © 2026 cy3329520
