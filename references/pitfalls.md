# 避坑与排错手册（Pitfalls & Troubleshooting）

本文件记录了在真实 Windows + Microsoft Edge + 超星学习通环境中踩过并解决的坑。排查时按现象对照。

## 1. CUA / Windows 平台层报错

| 现象 / 错误码 | 真实原因 | 正确处理方式 |
|---|---|---|
| `TypeError: win.getAccessibilityTree is not a function` | DSH 桥接返回的对象未 await，拿到的是 Thenable 代理 | 必须 `win = await app.getWindow(windowId)`；桥接方法返回 Promise 的都 await |
| `INVALID_ARGUMENT / missing required property` | 部分嵌套工具调用对多行模板字符串解析异常 | 用普通字符串或字符串数组 `.join("\n")` 拼接；或写入脚本文件后按路径执行 |
| `The request does not match the CUA operation schema`，随后 `NATIVE_EXITED` | `maxElements: 15000` 超出 Windows 接口 10000 上限 | 严格使用 `maxElements <= 10000`。断开后重新 `connectCua` |
| `NATIVE_OPERATION: Windows operation failed`（交卷瞬间） | 提交后页面跳转重渲染，辅助功能树正在变化 | 包 `try/catch`，sleep 2～4 秒重读树，检查 `任务点已完成`，不重复盲交 |
| `FOREGROUND_REQUIRED`（常见于 `win.scroll`） | Windows 下滚轮消息要求目标在前台 | 改用 `win.performAction(elId, "ScrollItem.ScrollIntoView")` 后台滚动 |
| `FOREGROUND_DENIED` | 前台锁或其他应用在前台，`app.activate()` 被拒 | 用 `invoke` / `ScrollIntoView` 后台驱动；确有必要且用户授权再切前台 |
| `WINDOW_CHANGED` | 读取过程中页面 DOM 变动 | 重新读树即可，`watchVideos` 已内置重试 |
| `Coordinate is outside the latest screenshot` | 按钮在视口外（y 为负或超图高）就坐标点击 | 先 `ScrollItem.ScrollIntoView`，sleep 800ms 再重读 bounds 和截图 |

## 2. 坐标换算公式

UIA `bounds` 是全局物理像素（根 Window 常见 `[-11,-11,2582,1550]`），`win.click([x,y])` 要的是最新截图像素坐标（如 2000×1194）：

```js
const [rx, ry, rw, rh] = rootBounds; // [x, y, width, height]
const px = Math.round((uiaX - rx) * shot.width / rw);
const py = Math.round((uiaY - ry) * shot.height / rh);
```

实操建议：**优先用 `invoke`**；坐标点击参考当次截图肉眼看到的圆点位置，或用徽章点击（瞄准选项行左侧 28px 的圆点，不是宽行正中心）。

## 3. 视频模块特有坑

- **播放器漏识别**：播放中的播放器是 `Group focused "视频播放器"`。写死 `Group "视频播放器"` 会漏掉正在播的，应写 `/Group (?:focused )?"视频播放器"/`。
- **文档节点在组节点之前**：iframe Document 排在播放器 Group 上方。先收集 Document 行，第二遍按 iframe 前缀回填时间。
- **包装组污染状态**：存在外层 `Group "任务点已完成 任务点未完成"`。必须精确匹配 `"(任务点已完成|任务点未完成)"` 且限定 `automationId="ext-gen"`。
- **侧栏虚拟列表截断**：`maxElements: 8000` 曾把目录截断在第 2 章导致误判全完成。用合法上限 10000，并在判定完成时确认预期章节号齐全（`expectedLabels`）。
- **页内黄色标不刷新**：播完后页内 `任务点未完成` 有时滞后不变，而侧边栏已绿勾。以它为准会重播已完成视频。**永远以侧边栏角标为准，并本地记录已播到结尾的播放器集合**。
- **进度 100% 但服务器未记任务点**：点一次重新播放，常刚播开头服务器即同步完成，观察侧边栏数字归零即可。
- **未完成提示弹窗**：不要点弹窗「下一节」（会跳去测验）。点 X（`popHeadFocusImg` / `popCloseFocusImg`）关闭，再侧边栏直跳。

## 4. 测验模块特有坑

- **字体混淆**：自定义字体把部分 Unicode 映射成别的字形，UIA 题干是乱码且无固定映射。直接看截图视觉读题。
- **选项节点被虚拟化省略**：未滚入视口的选项可能不在树里，坐标点击前用当次截图确认。
- **RadioButton 排序陷阱**：动态 ID 尾号不等于题序，按 ID 排序会串题。必须按 `bounds.y` 或「本题题号到下一题题号之间」的局部区间配对。
- **底部选项 invoke 偶尔无效**：最底部选项 UIA invoke 可能不改状态。脚本自动回读并 fallback 徽章坐标点击；提交前跑 `getSelectionAudit()` 确认无漏选。
- **多选漏选**：只有整题全空才弹「未做完」，少选一两项系统不提醒。务必自行核对多选字母集合（截图蓝块或像素脚本）。
- **点「提交」没立刻弹窗**：确认框需 2～5 秒渲染。点完轮询最多 20 秒等 `automationId="popok"`，不要急着补点。
- **确认按钮文字不一致**：确认框按钮 UIA 名称是「确定」、`popok`，界面显示「提交」。统一按 `automationId` 找。

## 5. 凭据安全卫生

- 不要把 Cookie、Token、密码写入仓库、README、日志或回复。
- 脚本调 GitHub API 时在单一进程内存中使用凭据管理器 token，绝不打印，输出先脱敏。
