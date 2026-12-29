---
name: chaoxing-cua-automation
description: 超星学习通（Chaoxing）视频刷课与章节测验自动化的电脑控制（CUA）技能。当用户要求自动播放学习通章节视频（静音、原速、不拖拽、保持页面在前台）、按任务点完成情况切下一视频或下一讲、或从第一章开始读题作答并提交 x.3 章节测验时使用。提供 UI Automation 辅助功能树 + 截图视觉混合方案、可直接复用的脚本模块、蓝块像素核验与安全提交守卫，支持 Windows 上的 Edge/Chrome。
---

# 超星学习通 CUA 刷课与章节测验

本技能总结并沉淀了在 Windows Edge 上真实跑通 1～10 章视频任务点（全部绿勾）与 10 套章节测验（平均分约 99 分）的完整工作流。核心是**辅助功能树（UIA）状态读取 + 截图视觉读题 + 坐标徽章点击 + 程序化提交前核验**四者配合，而不是盲猜坐标或相信页面上的单一标签。

## 0. 原则与用户确认

- 先确认用户授权范围：只刷视频、只做测验，还是两者都做；测验是否允许使用「重做」；遇到中途随堂弹题是否允许代答。
- 严格遵守学习通视频未完成规则：**1 倍速（不碰倍速）、静音、绝不拖拽进度条、播放未完成期间不离开该标签页、不最小化窗口**。若用户允许把 Edge 切到前台，优先保持前台；若前台切换被系统拒绝，不要反复强抢焦点，后台 UIA 操作同样能推进。
- 登录失效、出现滑块验证码、短信验证或安全提示时，**停下并交给用户处理**，绝不尝试绕过安全机制或查找密码。

## 1. 最小运行环境与适配器接口

本仓库脚本 `scripts/chaoxing_cua.mjs` 是纯 ESM（零第三方依赖），围绕一个 `win` 对象工作。无论在什么 Agent/模型中，只要提供满足下面接口的 `win` 即可直接复用：

```js
win = {
  getAccessibilityTree({ details, maxElements, maxDepth }) -> Promise<string>, // UIA 文本树
  getScreenshot() -> Promise<{ path, width, height }>, // 截图对象（含本地路径与像素尺寸）
  invoke(elementId) -> Promise,             // 后台 UIA 默认动作
  performAction(elementId, action, arg?) -> Promise, // 如 "ScrollItem.ScrollIntoView"
  click([x, y]) -> Promise                  // 坐标为最新一张截图的像素坐标（窗口级输入，不动系统鼠标）
}
```

### 在 DeepSeek Harness（DSH）中初始化

使用 `computer-use` 规范初始化桥接，并从 `app.getWindow()` **await** 出窗口代理（不 await 时拿到的是 Thenable 代理，直接调方法会报 `not a function`）：

```js
var { connectCua } = await import("file:///D:/Program%20Files%20(x86)/dsh/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-cua/lib/bridge.js");
var cua = connectCua(() => tools.cua);
var app = await cua.getApp('MSEdge'); // 先 listApps() 找到 Edge 的实际 id
var wins = await app.getWindows();
var win = await app.getWindow(wins.find(w => w.title.includes('学生学习页面') || w.title.includes('学习通')).windowId);

const { createChaoxing } = await import('file:///C:/Users/Polaris/.dsh/skills/chaoxing-cua-automation/scripts/chaoxing_cua.mjs');
const cx = createChaoxing(win);
```

注意：
- `getAccessibilityTree` 的 `maxElements` **最大只能传 10000**。传 15000 会触发底层协议 `NativeRequest.Parse` 报错甚至管道断开。页面大时用 `maxElements: 10000, maxDepth: 45`，并检查侧边栏目录是否被截断（见第 3 节防截断判断）。
- 每次长跑类工具调用可能被宿主超时或用户打断（fresh PTC 环境会清空变量）。建议每 5～9 分钟为一个批次返回日志，再接着调下一批；辅助模块落盘成文件，环境重置后重新 import 即可恢复，页面状态本身就保存在浏览器里。

## 2. 认识学习通页面结构

| 区域 | 特征 | 说明 |
|---|---|---|
| 章节类型 | 侧边栏 `x.1 视频`、`x.2 教学案例`、`x.3 章节测验` | 视频任务点在 x.1；x.3 是测验 |
| 待完成角标 | `ListItem "4.1 视频2"`、`ListItem "4.3 章节测验1"` | 名称末尾的数字 N 表示还有 N 个未完成任务点；无尾号（如 `"3.1 视频"`）即已完成，旁边显示绿勾 |
| 播放器组 | `Group "视频播放器" automationId="video"`（播放中可能带 `focused`） | 同一 iframe 内控件 ID 共享前 5 段前缀（如 `42/xxx/4/19/67`） |
| 页面内任务点标题 | `Group "任务点未完成" automationId="ext-gen1051"` | **视频刚播完时页内标题可能滞后不刷新**，不可单独作为完成依据 |
| 播放器按钮 | `播放视频`（未开播遮罩）、`暂停`（播放中）、`播放`（暂停或播完）、`静音`、`取消静音` | `Button "静音"` 只在**当前有声**时出现；点一次变 `取消静音` |
| 测验题目控件 | 题号 Text + `【单选题】`/`【多选题】`/`【判断题】` | 单选与判断是 `RadioButton`（带 `selected=true/false`），多选是 `CheckBox`（`Toggle` 模式） |

## 3. 模块 A：刷课流程（x.1 视频任务点）

推荐直接调用脚本中的 `cx.getVideoState()` 和 `cx.watchVideos(opts)`：

```js
// opts.expectedLabels 传预期章节号数组，防止辅助功能树截断后误判全部完成
const res = await cx.watchVideos({
  maxMs: 9 * 60 * 1000,          // 每批跑 9 分钟，返回后可继续调用下一批
  expectedLabels: ['1','2','3','4','5','6','7','8','9','10'],
  onLog: (s) => {},              // 按需收集摘要日志
});
```

### 为什么不能只用页面进度自己瞎点

1. **用侧边栏直跳 `x.1`，不要一路连点「下一节」**。连点「下一节」会穿过 `x.2 教学案例` 和 `x.3 章节测验`，在学习通弹出「当前章节还有任务点未完成，是否去完成？（去学习 / 下一节）」时极易卡在测验页或循环跳节。直接从目录 invoke `x.1 视频` 对应的 Group 项最干净。
2. **完成判定以侧边栏角标数字归零为准**。脚本里只匹配带 `automationId="ext-gen"` 的精确 `Group "任务点已完成|任务点未完成"`，避免把父级包装组 `"任务点已完成 任务点未完成"` 误算进去；同时本地维护 `donePrefixes`（已经播到 `当前时间 == 时长` 的播放器前缀），**绝不重播已播完的播放器**。
3. **页内 DOM 状态可能滞后**。当页内播放器都播完而侧边栏数字未归零时，等一小段时间后重新 invoke 一次侧边栏本节标题刷新状态（冷却 ≥ 45 秒）。
4. **静音按钮不变量**：只对按钮名为 `"静音"` 的播放器执行 invoke；一旦变为 `"取消静音"` 就绝不再点。标签页级静音（Edge 地址栏标签图标）也可靠，但不必强按 Ctrl+M（实测部分 Edge 版本快捷键不稳定）。

### 工具箱细节

- 后台滚动一律优先 `win.performAction(elementId, 'ScrollItem.ScrollIntoView')`。窗口级 `win.scroll(...)` 常常报 `FOREGROUND_REQUIRED`。
- 点击播放：先对播放器组 `ScrollIntoView`，sleep 800ms 后**重新读一次树**拿最新按钮 ID 再 `invoke`，连续点击冷却至少 20 秒。

## 4. 模块 B：章节测验流程（x.3）

这是最容易翻车也最考验流程纪律的部分。**核心认知：学习通对题干汉字做了自定义 WebFont 混淆**，辅助功能树里读到的题干常常是「鰢嘷嘻觜嘺」这类乱码（但部分字符又是正常的，没有固定全局替换表）。**不要在代码里猜乱码题干，直接用你的多模态视觉看截图读题！**

### 推荐节奏

1. `await cx.openSection('2', '章节测验')` 进入本章测验（若弹出未完成提示模态，脚本会自动关掉）。
2. `const struct = await cx.getQuizStructure()` 得到 `sections`（例如 22 单选 / 14 多选 / 16 判断）及每部分的题号范围（题号是连续的 1..N，单选→多选→判断）。各章题量不同（38～57 题都见过），每次必须先读结构。
3. 用 `await cx.scrollToQ(n)` 或 `cx.scrollToQ(n)` 滚到目标题号附近，然后 `inspect(await win.getScreenshot())` 截图读题。
4. 依据截图清晰汉字作答（单选用 `cx.setSingleOrJudge(n, letter)` / 判断用 `cx.setJudge(n, isTrue)`，这两个函数内部会「UIA invoke → 回读 selected → 坐标点徽章兜底」并返回 ok）：
   - 单选圆圈坐标截图里 x 约 139（当前缩放约 75% 时），多选方块约 x 152；用 `cx.setSingleOrJudge` 就不需要手估坐标。
   - 多选用 `cx.clickMultiOptions(n, ['A','B'])` 一次点完目标项，每项间隔 ≥ 260ms。**多选 CheckBox 是切换语义，绝不能对同一项重复调用盲 toggle**。
   - 连续坐标点击间隔至少 250ms，否则页面重绘会吞掉部分点击（曾出现第 26 题四项只中 A、D 的情况）。
5. 滚动下一屏时**记录已经覆盖的题号范围**，相邻两屏保留 1～2 题重叠以便核对蓝色选中圆点；遇到顶部被裁切或跳过的题号，单独滚回去补上。
6. 遇到模态提示或提交报错时先读弹窗 `Text` 内容再决定点哪个按钮。

### 提交前必做的三重核验

用户要求「检查好了再提交」，必须执行：

1. **单选 + 判断核验（UIA 精确回读）**：调用 `const audit = await cx.getSelectionAudit()`，`audit.missingRadioQuestions` 必须为空数组；同时把 `audit.map` 与你刚才作答的预期字母逐题比对（本模块能抓出「第 6 题想选 C 却点成了 B」这类手滑）。
2. **多选核验（截图 + 可选像素脚本）**：把 12～14 道多选分 3 屏滚入视口，截图肉眼确认蓝方块集合与你的预期一致。如需自动化像素核验，可调用脚本导出的 `buildPixelAuditPayload(questions, shot, rootRect)` 生成 JSON，再运行：
   ```bash
   python scripts/audit_quiz_pixels.py payload.json --expected expected.json
   ```
   脚本以蓝色像素（RGB 接近 `#409eff`）识别勾选状态并与 expected 比对，输出 `ok` 与 `mismatches`。
3. **安全提交与服务器兜底**：调用 `await cx.submitQuiz()`。
   - 它先在本地拦截未作答的单选/判断；
   - 通过坐标点击「提交」后轮询等待确认弹窗（弹窗加载有时需要 2～5 秒，**不要点完立刻判定失败去乱点**）；
   - 若弹窗显示 `"您还有未做完的 ... ，确认提交吗？"`，脚本会自动点击「取消」并返回 `{ ok:false, cancelledIncomplete:true, missingWarning }` —— 收到这个结果就按提示类型去补齐，然后再交，**绝不强点确定交白卷部分**；
   - 正常确认框为 `"确认提交？"`（按钮 automationId `popok`，界面文字显示「提交」）。提交成功后页面进入批阅视图，返回 `{ ok, score, taskCompleted }`。

## 5. 模块 C：最终验收与收尾

- 调用 `await cx.verifySectionsCompleted(['1.1 视频','1.3 章节测验', ...])`（会点击浏览器刷新并核对目录标签尾部没有未完成任务数字、所有目标项齐全）。
- 报告各章视频与测验分数。学习通成绩一般已计入任务点，不必为 1 分之差擅自消耗重做次数（除非用户明确要求刷满 100）。
- 恢复你改过的浏览器缩放（如缩到过 75% 可还原）、不最小化页面、清理自己创建的临时图片/JSON 文件。

## 6. 深入排错

遇到报错码（`FOREGROUND_REQUIRED`、`FOREGROUND_DENIED`、`WINDOW_CHANGED`、`NATIVE_EXITED`）、选项漏选、坐标系偏移或提交无反应时，先查 `references/pitfalls.md` 对应条目。
