# dsh-usage-cost

一个可插拔的 DSH 插件，可以在本机构建页面显示**账户余额**、以及估算的**会话花费**和**单条对话花费**：

| 位置 | 显示 |
|---|---|
| 侧栏底部（Settings / 账号旁） | `账户余额：¥209.00`（CNY 优先，悬停看充值+赠金全部钱包） |
| 会话标题行右侧 | `本会话花费约￥2.65`（有未定价模型时显示「至少」） |
| 每条回答的图标操作行（与「用量」同一行） | `约为￥0.03` |

> 说明：DSH 只在 `conversation.chat.assistant-actions` 暴露了消息操作区扩展点，没有把「用量」胶囊内部作为 slot 暴露出来，所以纯插件只能把花费放在同一行的图标区（copy 与 branch 之间）；要塞进胶囊内部需要改 ui-chat 核心，不再是即插即用。

其中会话花费和单条对话花费的金额按 DeepSeek 官方价目**估算**：高峰/空闲时段（北京时间，工作日 09:00–12:00、14:00–18:00，排除法定节假日）、缓存命中/未命中、按模型选择单价。

## 结构

```
index.js          宿主插件：注册 usageCost 会话投影（整会话 + 每轮花费）
cost.js           价格表、时段/节假日规则、费用 fold（可单独测试）
client.js         浏览器插件：侧栏余额、会话花费、每轮花费三个挂载点
cordis.patch.yml  把宿主插件插入 profile 组合
locale/*.json     插件市场展示用的标题/描述
test/cost.test.mjs 宿主 fold 的 Node 冒烟测试（node test/cost.test.mjs）
```

## 安装（本地 profile）

1. 把本目录放到任意位置（示例：`C:/Users/<you>/Documents/deepseek-harness/default-workspace/plugins/dsh-usage-cost`）。
2. 在 DSH profile 的 `package.json` 里加依赖与 bundle：

```json
"dependencies": {
  "@local/dsh-usage-cost": "link:C:/Users/<you>/Documents/deepseek-harness/default-workspace/plugins/dsh-usage-cost"
},
"dsh": {
  "profile": {
    "bundles": [
      "@deepseek-ai/dsh-base",
      "@deepseek-ai/dsh-web-app",
      "@local/dsh-usage-cost"
    ]
  }
}
```

3. 让 profile 的 `node_modules/@local/dsh-usage-cost` 指向本目录（`link:` 依赖或目录联接/软链）。
4. 重启 `dsh web`（宿主半需要注册投影，必须重启，刷新页面不够）。
5. 浏览器刷新页面。

## 维护价格

价格、别名、节假日都在 `cost.js` 顶部：

- `PRICES`：每百万 token 的人民币单价（`peak` / `idle`）
- `ALIASES`：旧模型名 → 当前模型
- `HOLIDAY_RANGES`：法定节假日区间（每年补一次）
- `PRICE_VERSION`：改价/改节假日/改规则时**必须**递增；它同时是投影的 `stateVersion`，会让旧价算出的缓存结果失效

官方来源：[模型 & 价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)、[2026 年节假日安排](https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm)。

## 已知边界

- 只统计 assistant 尝试的用量（与 DSH 的 token 用量口径一致），不包含压缩摘要等非助手模型调用。
- 未定价模型不贡献金额，只让会话读数变成「至少」/不显示该轮金额。
- 余额来自账号 Remote API，未登录或读取失败时该位置不显示；页面可见时每 60 秒刷新一次，切回页面立即刷新。
