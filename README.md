# 超星学习通 CUA 刷课与章节测验 Skill (`chaoxing-cua-automation`)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20%2B%20Edge%2FChrome-blue)
![Type](https://img.shields.io/badge/type-Agent%20Skill%20%2F%20CUA-green)

> 一套可跨会话、跨 Agent、跨模型复用的**超星学习通（Chaoxing）视频刷课 + 章节测验自动作答**方法论与可执行脚本。采用 **UI Automation 辅助功能树 + 截图视觉读题 + 坐标点击 + 提交前核验** 的混合架构，天然规避学习通的自定义字体反爬与控件虚拟化问题。

> *English summary: A reusable Agent Skill and zero-dependency script toolkit for automating Chaoxing (超星学习通) course video task points and chapter quizzes via Computer Use (UIA + screenshot vision). Tested on Windows with Microsoft Edge and DeepSeek Harness.*

## ✨ 特性与实测效果

- **视频刷课**：自动静音（识别 `静音` / `取消静音` 状态不变量）、原速播放、不拖拽进度条、保持页面前台/可见、一题播完自动播同页下一个（滚入视口）、整讲完成后自动从目录跳下一讲未完成视频。
- **防误判**：以侧边栏「待完成角标数字归零」为完成真值，本地记录已播完播放器防重播；兼容页内任务点标签滞后与 UI 包装组干扰。
- **章节测验**：支持单选、多选、判断三种题型；针对学习通**自定义字体混淆（UIA 文本是乱码）**采用截图视觉读题，通过题号局部区间配对 RadioButton 避免动态 ID 串题。
- **提交前三重核验**：① 本地 UIA `selected` 回读核验单选/判断并与预期答案比对；② 截图/蓝块像素脚本核验多选集合；③ 提交后弹窗轮询，遇到「您还有未做完的…」**自动取消拒绝交卷**并返回漏题提示，交完回读成绩与任务点状态。
- **实战验证**：在真实课程 1～10 章上完成全部视频任务点（全绿勾）与 10 套章节测验（分数 95.1～100 分，平均分约 99 分）。

## 📦 仓库结构

```text
chaoxing-cua-automation/
├── SKILL.md                        # 技能主文件（Agent 加载的核心 SOP 与规则）
├── README.md                       # 本说明文档
├── LICENSE                         # MIT 许可证
├── package.json                    # ESM 元信息（type: module）
├── scripts/
│   ├── chaoxing_cua.mjs            # 可复用零依赖 JS 模块（视频监控、题目解析、核验、安全提交）
│   └── audit_quiz_pixels.py        # 可选：基于截图蓝色选项块的像素核验工具（依赖 Pillow）
└── references/
    └── pitfalls.md                 # 详细避坑与报错对照手册
```

## 🚀 安装方法

### 方式一：DeepSeek Harness（DSH）用户

把本仓库克隆到 DSH 的用户级 skills 目录（Windows 为 `%USERPROFILE%\.dsh\skills\`）：

```powershell
git clone https://github.com/njb521/chaoxing-cua-automation.git "$env:USERPROFILE\.dsh\skills\chaoxing-cua-automation"
```

安装后新开一个会话，直接对 Agent 说：

> 「用 chaoxing-cua-automation 技能帮我把学习通剩下的视频刷完，然后完成第 1～10 章章节测验，检查好了再提交。」

DSH 会自动把 `SKILL.md` 注入技能目录供任意模型选择调用。

### 方式二：Claude Code / 其他支持 SKILL.md 的 Agent

```bash
git clone https://github.com/njb521/chaoxing-cua-automation.git ~/.claude/skills/chaoxing-cua-automation
# 或项目级目录：
git clone https://github.com/njb521/chaoxing-cua-automation.git .claude/skills/chaoxing-cua-automation
```

### 方式三：任意模型 / 自写脚本直接调用 JS 模块

脚本本身不依赖任何特定框架，只需要你的电脑控制层（Computer Use 工具、Playwright 桥接、自写 pyautogui/UIAutomation 包装等）提供一个 `win` 适配对象，满足以下 5 个方法：

```js
const winAdapter = {
  async getAccessibilityTree({ details, maxElements, maxDepth }) { /* 返回 UIA 文本树字符串 */ },
  async getScreenshot() { /* 返回 { path, width, height } */ },
  async invoke(elementId) { /* 触发默认动作（UIA Invoke / SelectionItem） */ },
  async performAction(elementId, action, arg) { /* 支持 "ScrollItem.ScrollIntoView" */ },
  async click([x, y]) { /* 在最新截图的 (x, y) 像素位置左键点击一次（窗口级） */ },
};
```

在 DSH 中一行初始化示例：

```js
import { createChaoxing } from "./scripts/chaoxing_cua.mjs";
const cx = createChaoxing(win, { navSettleMs: 11000 });

// 1. 刷课（每批 9 分钟，超时后可继续调）
await cx.watchVideos({
  maxMs: 9 * 60 * 1000,
  expectedLabels: ["1","2","3","4","5","6","7","8","9","10"],
  onLog: (s) => console.log(s),
});

// 2. 进入第 2 章测验
await cx.openSection("2", "章节测验");
const structure = await cx.getQuizStructure(); // 题量、单多判分段范围

// 3. 滚动与读题：模型自己调用 win.getScreenshot() 并视觉查看
await cx.scrollToQ(1);
// ... 看图作答 ...
await cx.setSingleOrJudge(1, "B");   // 自动 UIA 选择 + 回读 + 坐标兜底
await cx.setJudge(35, true);         // true=对(A), false=错(B)
await cx.clickMultiOptions(23, ["A","C"]); // 多选每项点一次，点完截图核对

// 4. 提交前核验 + 安全提交
const audit = await cx.getSelectionAudit();
if (audit.missingRadioQuestions.length === 0) {
  const result = await cx.submitQuiz(); // 有未做完警告会自动取消
  console.log(result); // { ok, score, taskCompleted }
}

// 5. 最终绿勾验收
await cx.verifySectionsCompleted();
```

## 🧪 可选：多选蓝块像素核验脚本

当多选题担心漏选时，可用 `audit_quiz_pixels.py` 根据选项蓝色方块像素做客观校验：

```bash
pip install pillow
# 在 JS 侧导出 payload（需要把 questions, shot, rootRect 传入导出函数）：
# import { buildPixelAuditPayload } from "./scripts/chaoxing_cua.mjs";
# fs.writeFileSync("payload.json", JSON.stringify(buildPixelAuditPayload(qs, shot, rootRect)));
python scripts/audit_quiz_pixels.py payload.json --expected expected.json
```

输出 JSON 中包含 `ok`、`mismatches`（期望与实测不符的题号及字母）与 `unverifiedOffscreenMulti`（屏幕外未能像素验证的多选题）。

## ⚠️ 重要注意事项

1. **字体混淆**：不要试图解析 UIA 中的题干汉字文本（会出现「鰢嘷嘻觜嘺」这类乱码），交给模型的视觉能力看截图。
2. **前台与可见性**：未完成视频要求页面可见不可最小化。如果 `app.activate()` 报 `FOREGROUND_DENIED`，不要死循环强抢前台，用后台 UIA 指令推进播放。
3. **节点上限**：`getAccessibilityTree` 的 `maxElements` 不要超过 `10000`（Windows 桥接协议硬限制，超了会断管）。
4. **合理使用与学术诚信声明**：本项目仅用于个人课程辅助、RPA 流程研究与授权范围内的自动化测试。使用者应自行遵守所在学校、单位及超星平台的相关规定，并对作答内容负责。

## 📄 许可证

[MIT](LICENSE) © njb521
