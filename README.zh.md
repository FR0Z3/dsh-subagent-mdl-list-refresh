# 子代理模型刷新

一个 DeepSeek Harness 插件：按当前设置刷新**已经打开**的会话的子代理模型白名单，让后加的模型无需新建会话就能选用。

## 问题

DSH 在创建 Agent 时，把该会话允许的子代理 LLM 路线记进一条持久事件 `subagent/model-selection-policy`。折叠这些事件的官方投影**只认第一条**：

```js
apply: (policy, event) => {
  if (policy !== null || event.type !== 'subagent/model-selection-policy') return policy
  return event.data.allowedModels
}
```

所以往 **设置 → 子代理** 里加服务商或模型，只对之后新建的会话生效。老会话会一直沿用创建时那份清单 —— `list_subagent_models` 始终偏窄，显式指定 `provider`/`model` 委派时也会被委派预检拒绝 —— 直到会话重开。

## 这个插件做什么

它把那个投影键改成「后写入的策略生效」，并在需要时追加一条更新的策略事件。Harness 的其余部分不变：会话日志仍是唯一事实来源，官方设置服务、`list_subagent_models`、委派预检读的都是同一个投影单元，因此彼此一致。

| 入口 | 行为 |
|---|---|
| `/subagent-models` | 报告本会话记录的路线、设置授权的路线、两者是否一致、当前投影模式。不写入。 |
| `/subagent-models refresh` | 两者不一致时写入更新的策略，并回读确认已生效。 |
| `refresh_subagent_models` 工具 | 同样的比对，给模型用：只在记录过期时刷新，无需改动时返回 `current` 且不写入。 |
| **设置 → 子代理模型刷新** | 一个预览按钮和一个刷新按钮，扫描本窗口所有已打开的会话；旁边是本插件的开关。 |
| 恢复会话 | 会话再次打开时比对记录与设置，过期才纠正。 |

## 用法

1. 照常去 **设置 → 子代理** 添加模型或服务商。
2. 在老会话里运行 `/subagent-models`，确认它过期了。
3. 运行 `/subagent-models refresh`，或到 **设置 → 子代理模型刷新** 按「刷新已打开的会话」。模型也可以用 `refresh_subagent_models` 工具自己做。
4. 再让模型委派一次；`list_subagent_models` 现在会列出新路线。

之后查询 `list_subagent_models` 时，只传 `provider` 就能列出该服务商的模型 —— 要**省略** `model`，不要传空字符串，那个工具会拒绝空值。

## 限制

- **原地接管，且与官方折叠方式耦合。** 插件用同一个投影键、同一个 `stateVersion` 注册，再把折叠函数装到共享单元上。如果将来 Harness 提高了 `stateVersion`，注册会被拒绝，插件会明确报 `degraded` 而不是假装刷新成功；那种情况下只有从未记录过策略的会话还能写入。每次升级 DSH 后建议复核。
- **已关闭的会话不会被改写。** 只处理进程内已加载的会话；关闭的会话会在下次打开时纠正，因为持久化加载会以 `resume` 宣告自己。
- **禁用插件会让受影响的会话回退。** 官方折叠取第一条策略，所以被本插件刷新过的会话会回到最初那份清单。卸载时插件会把官方折叠还原到共享单元上，所以这是回退，不是崩溃。
- **刷新事件只写日志。** `subagent/model-selection-policy` 不是 surface 事件，所以这次写入不进入模型可见的消息流，不改提示词、不破坏 KV 前缀。
- **这不是绕过授权。** 它重读的就是官方功能写入的那份设置，无法授权设置里没有的路线。

## 配置

所有字段都是 volatile，改动无需重启。有两个例外，因为它们给注册物命名：`toolName` 和 `commandName` 在插件注册对应资源时读取，改它们需要重载。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 所有刷新路径的总开关。 |
| `autoRefreshOnAgentStart` | `true` | 会话再次打开时比对并纠正。 |
| `exposeTool` | `true` | 注册给模型用的 `refresh_subagent_models` 工具。 |
| `toolName` | `refresh_subagent_models` | 该工具名；改名需重载。 |
| `commandName` | `subagent-models` | 斜杠命令名；改名需重载。 |
| `exposeClientRoute` | `true` | 注册设置页背后的浏览器路由。 |

## 安装

按正常方式把包装进 profile（插件管理器，或 `pnpm add dsh-subagent-models-refresh`），再把这一行加进 profile 的 `cordis.patch.yml`：

```yaml
- id: subagent-models-refresh
  name: dsh-subagent-models-refresh
  config:
    enabled: true
    autoRefreshOnAgentStart: true
    exposeTool: true
    toolName: refresh_subagent_models
    commandName: subagent-models
    exposeClientRoute: true
```

行 id 同时是浏览器半边编辑的设置命名空间，所以要和包名保持一致。只有改这一行或 `package.json` 才需要重载。

## 测试

测试跑在**真实的** Harness 包上 —— 真实投影注册表、官方设置服务、真实 `list_subagent_models` 工具 —— 不是桩，所以能证明接管在你装的这个版本上成立：

```powershell
pnpm install   # 只需一次，装 devDependencies
pnpm test
```

- `tests/logic.test.mjs` —— 纯比对逻辑，包括「一致的清单绝不重写」。
- `tests/host.test.mjs` —— 原地刷新、幂等、Volatile 配置实时生效、浏览器路由、`stateVersion` 降级、卸载还原。
- `tests/client.test.mjs` —— 插槽注册、面板渲染、`locale/*.json` 与内联词典的一致性。

## 兼容性

`@deepseek-ai/dsh-session` 和 `@deepseek-ai/schemastery` 是 peer 依赖，由宿主 Harness 提供。接管行为绑定官方投影的 `stateVersion`（当前为 `1`）；它变化时插件会安全降级，而不是谎报成功。
