/**
 * chaoxing_cua.mjs — Reusable Computer-Use helpers for Chaoxing (超星学习通)
 * Works with DeepSeek Harness CUA window objects, or any adapter implementing:
 *   win.getAccessibilityTree({ details, maxElements, maxDepth }) -> Promise<string>
 *   win.getScreenshot() -> Promise<{ path, width, height }>
 *   win.invoke(elementId) -> Promise
 *   win.performAction(elementId, action, arg?) -> Promise
 *   win.click([x, y]) -> Promise  // x, y in latest screenshot pixels
 * Pure ESM, zero external dependencies.
 */
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LETTERS = ["A", "B", "C", "D", "E", "F"];

export function createChaoxing(win, options = {}) {
  const cfg = {
    maxElements: 10000, // Windows UIA bridge hard limit is 10000; do NOT exceed.
    maxDepth: 45,
    navSettleMs: 11000,
    clickDelayMs: 260,
    pollMs: 14000,
    ...options,
  };

  async function getTree() {
    return await win.getAccessibilityTree({ details: true, maxElements: cfg.maxElements, maxDepth: cfg.maxDepth });
  }
  const linesOf = (tree) => tree.split("\n");

  function quizPrefix(tree) {
    const dm = tree.match(/- \[([^\]]+)\] Document[^\n]*"做作业"/);
    return dm ? dm[1].split("/").slice(0, -1).join("/") + "/" : "";
  }
  function parseBounds(line) {
    const m = line.match(/bounds=\[(-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)\]/);
    return m ? m.slice(1, 5).map(Number) : null;
  }
  async function getRootRect() {
    const t = await getTree();
    const m = t.match(/- \[\d+\] Window[^\n]*bounds=\[(-?[\d.]+),(-?[\d.]+),([\d.]+),([\d.]+)\]/);
    return m ? m.slice(1, 5).map(Number) : [0, 0, 2560, 1528];
  }
  async function clickUiaRect(b) {
    const shot = await win.getScreenshot();
    const r = await getRootRect();
    const px = Math.max(2, Math.min(shot.width - 2, Math.round((b[0] + b[2] / 2 - r[0]) * shot.width / r[2])));
    const py = Math.max(2, Math.min(shot.height - 2, Math.round((b[1] + b[3] / 2 - r[1]) * shot.height / r[3])));
    await win.click([px, py]);
  }
  async function clickOptionBadge(optBounds) {
    const shot = await win.getScreenshot();
    const r = await getRootRect();
    // Aim at option circle/square near left of wide row, vertically centered.
    const px = Math.max(2, Math.min(shot.width - 2, Math.round((optBounds[0] + 28 - r[0]) * shot.width / r[2])));
    const py = Math.max(2, Math.min(shot.height - 2, Math.round((optBounds[1] + optBounds[3] / 2 - r[1]) * shot.height / r[3])));
    await win.click([px, py]);
  }
  async function closeModal() {
    const t = await getTree();
    const m = t.match(/- \[([^\]]+)\] Button "关闭" automationId="pop(?:Head|Close)FocusImg"/);
    if (m) { try { await win.invoke(m[1]); } catch (e) {} await sleep(1200); return true; }
    return false;
  }
  function findSidebarGroupFromTree(t, num, keyword) {
    const ls = linesOf(t);
    const numEsc = String(num).replace(".", "\\.");
    const labelRe = new RegExp("ListItem \"" + numEsc + "\\s" + keyword);
    for (let i = 0; i < ls.length; i++) {
      if (labelRe.test(ls[i])) {
        for (let j = i + 1; j <= Math.min(i + 3, ls.length - 1); j++) {
          if (ls[j].includes("Group") && ls[j].includes("helpText=\"" + keyword + "\"")) {
            const m = ls[j].match(/- \[([^\]]+)\]/);
            if (m) return m[1];
          }
          if (ls[j].includes("ListItem")) break;
        }
      }
    }
    return null;
  }
  async function openSection(num, keyword = "视频") {
    await closeModal();
    const t = await getTree();
    const gid = findSidebarGroupFromTree(t, num, keyword);
    if (!gid) return { ok: false, why: "sidebar item not found for " + num + " " + keyword };
    await win.invoke(gid);
    await sleep(cfg.navSettleMs);
    await closeModal();
    return { ok: true };
  }
  // ---------------- VIDEO COURSE ----------------
  async function getVideoState() {
    const tree = await getTree();
    const lines = linesOf(tree);
    const players = {};
    const taskHeaders = [];
    const tabMuted = /取消标签页静音|音频已静音/.test(tree);
    const mm = tree.match(/- \[([^\]]+)\] Button "关闭" automationId="pop(?:Head|Close)FocusImg"/);
    const modalClose = mm ? mm[1] : null;
    let url = "", goStudyBtn = null, nextBtn = null;
    const docLines = [], btnEntries = [], sideItems = [];

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      let m;
      if ((m = l.match(/"地址和搜索栏" = "([^"]+)"/))) url = m[1];
      // Exact task status group only (NEVER wrapper "任务点已完成 任务点未完成").
      if ((m = l.match(/Group "(任务点已完成|任务点未完成)"[^\n]*automationId="ext-gen[^\n]*bounds=\[([\d,-]+)\]/))) {
        taskHeaders.push({ status: m[1], y: Number(m[2].split(",")[1]) });
      }
      // Group may carry focused between Group and quoted name.
      if ((m = l.match(/Group (?:focused )?"视频播放器".*?automationId="video".*?bounds=\[([\d,-]+)\]/))) {
        const id = l.match(/- \[([^\]]+)\]/)[1];
        const prefix = id.split("/").slice(0, 5).join("/");
        players[prefix] = { prefix, y: Number(m[1].split(",")[1]), docId: id, tm: null, playOverlay: null, pauseBtn: null, playBtn: null, muteBtn: null, unmuteBtn: null };
      }
      // Sidebar x.1: "4.1 视频" = done; "4.1 视频2" = 2 unfinished task points.
      if ((m = l.match(/- \[([^\]]+)\] ListItem "(\d+)\.1 视频(\d*)"/))) {
        const gm = lines[i + 1] && lines[i + 1].match(/- \[([^\]]+)\] Group helpText="视频"/);
        sideItems.push({ label: m[2], remaining: m[3] ? Number(m[3]) : 0, groupId: gm ? gm[1] : null });
      }
      const md = l.match(/- \[([^\]]+)\] Document [^\n]* = "([\s\S]*)"/);
      if (md) docLines.push({ id: md[1], val: md[2] });
      const bm = l.match(/- \[([^\]]+)\] Button(?:\s+disabled)?(?:\s+focused)?(?:\s+"([^"]*)")?/);
      if (bm) btnEntries.push({ id: bm[1], name: bm[2] || "", line: l });
    }

    // Second pass: iframe Document can precede player Group in tree order.
    for (const d of docLines) {
      const prefix = d.id.split("/").slice(0, 5).join("/");
      if (players[prefix] && d.val.includes("当前时间")) {
        const tm = d.val.match(new RegExp("当前时间[^]*?([0-9]+:[0-9]+)[^]*?/[^]*?时长[^]*?([0-9]+:[0-9]+)"));
        if (tm) players[prefix].tm = [tm[1], tm[2]];
      }
    }
    for (const b of btnEntries) {
      const { id, name, line } = b;
      if (name === "去学习") goStudyBtn = id;
      if (name === "下一节" && line.includes("automationId=\"prevNextFocusNext\"")) nextBtn = id;
      const prefix = id.split("/").slice(0, 5).join("/");
      if (players[prefix]) {
        if (name === "暂停") players[prefix].pauseBtn = id;
        else if (name === "播放视频") players[prefix].playOverlay = id;
        else if (name === "播放" || name === "重新播放" || name === "重播") players[prefix].playBtn = id;
        else if (name === "静音") players[prefix].muteBtn = id; // Present ONLY when unmuted.
        else if (name === "取消静音") players[prefix].unmuteBtn = id;
      }
    }
    const plist = Object.values(players).sort((a, b) => a.y - b.y);
    for (const p of plist) {
      const above = taskHeaders.filter((h) => h.y <= p.y + 30).sort((a, b) => b.y - a.y);
      p.taskStatus = above.length ? above[0].status : null;
    }
    return { url, tabMuted, players: plist, taskHeaders, goStudyBtn, modalClose, nextBtn, sideItems };
  }

  /** Plays unfinished "x.1 视频" sections; sidebar badge remaining count is ground truth. */
  async function watchVideos(opts = {}) {
    const maxMs = opts.maxMs || 540000;
    const pollMs = opts.pollMs || cfg.pollMs;
    const allowedLabels = opts.allowedLabels ? new Set(opts.allowedLabels.map(String)) : null;
    const expectedLabels = opts.expectedLabels || null;
    const onLog = opts.onLog || (() => {});
    const logs = [];
    const log = (s) => { logs.push(s); onLog(s); };
    const t0 = Date.now();
    let currentLabel = null;
    let donePrefixes = new Set(), knownInitialDone = new Set();
    let lastPlayClick = 0, lastNavClick = 0, lastReload = 0, maxSideCount = 0;

    const sideComplete = (items) => {
      maxSideCount = Math.max(maxSideCount, items.length);
      const enough = expectedLabels
        ? expectedLabels.every((l) => items.some((i) => i.label === String(l)))
        : items.length >= Math.max(8, maxSideCount);
      return enough && items.length > 0;
    };

    while (Date.now() - t0 < maxMs) {
      try {
        const st = await getVideoState();
        if (st.modalClose) {
          try { await win.invoke(st.modalClose); } catch (e) {}
          log("Closed modal"); await sleep(1500); continue;
        }
        const todo = st.sideItems.filter((i) => i.remaining > 0 && i.groupId && (!allowedLabels || allowedLabels.has(String(i.label))));
        if (!todo.length) {
          if (sideComplete(st.sideItems)) { log("All target video sections completed."); return { completed: true, logs }; }
          log("Sidebar list partial (" + st.sideItems.length + "), re-observing...");
          await sleep(4000); continue;
        }
        const target = todo[0];
        if (currentLabel !== target.label) {
          if (Date.now() - lastNavClick > 15000) {
            await win.invoke(target.groupId);
            lastNavClick = Date.now(); currentLabel = target.label;
            donePrefixes = new Set(); knownInitialDone = new Set();
            log("Navigated to " + target.label + ".1 (remaining=" + target.remaining + ")");
            await sleep(cfg.navSettleMs);
            const stN = await getVideoState();
            for (const p of stN.players) if (p.taskStatus === "任务点已完成") knownInitialDone.add(p.prefix);
            continue;
          }
          await sleep(3000); continue;
        }
        const playing = st.players.filter((p) => p.pauseBtn && !donePrefixes.has(p.prefix));
        if (playing.length) {
          for (const p of playing) {
            if (p.muteBtn) { try { await win.invoke(p.muteBtn); log("Muted unmuted player"); } catch (e) {} }
          }
          log("Playing " + target.label + ".1 at " + (playing[0].tm ? playing[0].tm.join("/") : "?") + " sideRem=" + target.remaining);
        } else {
          for (const p of st.players) {
            if (p.tm && p.tm[0] === p.tm[1] && p.playBtn && !knownInitialDone.has(p.prefix)) {
              donePrefixes.add(p.prefix); log("Reached end " + p.tm.join("/") + "; marked done");
            }
          }
          const cand =
            st.players.find((p) => !donePrefixes.has(p.prefix) && !knownInitialDone.has(p.prefix) && p.playOverlay) ||
            st.players.find((p) => !donePrefixes.has(p.prefix) && !knownInitialDone.has(p.prefix) && p.playBtn);
          if (cand && Date.now() - lastPlayClick > 20000) {
            try { await win.performAction(cand.docId, "ScrollItem.ScrollIntoView"); } catch (e) {}
            await sleep(800);
            const st2 = await getVideoState();
            const c2 = st2.players.find((p) => p.prefix === cand.prefix);
            const btn = c2 && (c2.playOverlay || c2.playBtn);
            if (btn) { await win.invoke(btn); lastPlayClick = Date.now(); log("Started/resumed player"); }
          } else if (!cand && Date.now() - lastReload > 45000) {
            lastReload = Date.now();
            await win.invoke(target.groupId);
            log("Reloaded section " + target.label + ".1 to sync status");
            await sleep(cfg.navSettleMs);
            const stN = await getVideoState();
            donePrefixes = new Set(); knownInitialDone = new Set();
            for (const p of stN.players) if (p.taskStatus === "任务点已完成") knownInitialDone.add(p.prefix);
            continue;
          }
        }
        await sleep(pollMs);
      } catch (e) {
        log("WARN: " + (e && e.message ? e.message : String(e)));
        await sleep(5000);
      }
    }
    return { completed: false, logs, reason: "timeout" };
  }
  // ---------------- CHAPTER QUIZ ----------------
  async function getQuizStructure() {
    const t = await getTree();
    let total = null;
    const sections = [];
    for (const l of linesOf(t)) {
      const mt = l.match(/Text [^\n]*?"题量:\s*(\d+)"/);
      if (mt) total = Number(mt[1]);
      const ms = l.match(/Text "([一二三四五六])\. (单选题|多选题|判断题)（共(\d+)题）"/);
      if (ms) {
        const type = ms[2] === "单选题" ? "single" : (ms[2] === "多选题" ? "multi" : "judge");
        sections.push({ label: ms[1], type, count: Number(ms[3]) });
      }
    }
    let nextN = 1;
    for (const s of sections) { s.start = nextN; s.end = nextN + s.count - 1; nextN = s.end + 1; }
    return { total, sections };
  }

  async function getQuizQuestions() {
    const t = await getTree();
    const ls = linesOf(t);
    const dp = quizPrefix(t);
    const qHeaders = [], rawOpts = [];
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i];
      if (!l.includes(dp)) continue;
      const b = parseBounds(l);
      if (!b) continue;
      let m = l.match(/- \[([^\]]+)\] Text[^\n]*"(\d+)" = "\d+"/);
      if (m) {
        let type = null;
        for (let j = i + 1; j <= Math.min(i + 8, ls.length - 1); j++) {
          const tm = ls[j].match(/"(【单选题】|【多选题】|【判断题】)"/);
          if (tm) { type = tm[1] === "【单选题】" ? "single" : (tm[1] === "【多选题】" ? "multi" : "judge"); break; }
          if (/Text [^\n]*"\d+" = "\d+"/.test(ls[j])) break;
        }
        if (type && b[0] < 320) qHeaders.push({ n: Number(m[2]), type, y: b[1], id: m[1] });
        continue;
      }
      m = l.match(/- \[([^\]]+)\] (RadioButton|CheckBox)(?:\s+selected=(\w+))?[^\n]*?"([^"]*)"/);
      if (m) rawOpts.push({ id: m[1], role: m[2], sel: m[3] === "true", label: m[4], b, y: b[1] });
    }
    qHeaders.sort((a, b) => a.y - b.y);
    rawOpts.sort((a, b) => a.y - b.y);
    return qHeaders.map((q, idx) => {
      const top = q.y - 5;
      const bottom = idx + 1 < qHeaders.length ? qHeaders[idx + 1].y - 10 : q.y + 900;
      const opts = rawOpts.filter((o) => o.y >= top && o.y <= bottom).sort((a, b) => a.y - b.y)
        .map((o, i) => ({ ...o, letter: LETTERS[i] }));
      return { n: q.n, type: q.type, y: q.y, id: q.id, options: opts };
    });
  }

  async function scrollToQ(n) {
    const qs = await getQuizQuestions();
    const q = qs.find((x) => x.n === Number(n));
    if (!q) return false;
    try { await win.performAction(q.id, "ScrollItem.ScrollIntoView"); } catch (e) {}
    await sleep(800);
    return true;
  }

  async function ensureQuestionVisible(n, letters) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const qs = await getQuizQuestions();
      const q = qs.find((x) => x.n === Number(n));
      if (!q) return false;
      const targets = letters ? q.options.filter((o) => letters.includes(o.letter)) : q.options;
      if (targets.every((o) => o.b[1] >= 260 && (o.b[1] + o.b[3]) <= 1330)) return true;
      const anchor = targets.length ? targets[targets.length - 1] : q;
      const later = qs.find((x) => x.y > q.y + 250);
      try {
        if (q.y < 260 && later) await win.performAction(later.id, "ScrollItem.ScrollIntoView");
        else await win.performAction(anchor.id || q.id, "ScrollItem.ScrollIntoView");
      } catch (e) {}
      await sleep(700);
    }
    return true;
  }

  /** Sets single/judge option via UIA invoke, verifies selected state, falls back to badge click. */
  async function setSingleOrJudge(n, letter) {
    letter = String(letter).toUpperCase();
    for (let pass = 0; pass < 3; pass++) {
      const qs = await getQuizQuestions();
      const q = qs.find((x) => x.n === Number(n));
      if (!q) return { ok: false, why: "question not found" };
      const target = q.options.find((o) => o.letter === letter);
      if (!target) return { ok: false, why: "option not found" };
      if (target.sel) return { ok: true, n: Number(n), letter };
      if (target.role === "RadioButton") { try { await win.invoke(target.id); } catch (e) {} }
      else {
        await ensureQuestionVisible(Number(n), [letter]);
        const qsM = await getQuizQuestions();
        const qM = qsM.find((x) => x.n === Number(n));
        const tM = qM && qM.options.find((o) => o.letter === letter);
        if (tM) await clickOptionBadge(tM.b);
        await sleep(350); continue;
      }
      await sleep(350);
      const qsNow = await getQuizQuestions();
      const cur = qsNow.find((x) => x.n === Number(n));
      const tNow = cur && cur.options.find((o) => o.letter === letter);
      if (tNow && tNow.sel) return { ok: true, n: Number(n), letter };
      // Coordinate fallback for bottom-row UIA quirks.
      await ensureQuestionVisible(Number(n), [letter]);
      const qsFresh = await getQuizQuestions();
      const qF = qsFresh.find((x) => x.n === Number(n));
      const tF = qF && qF.options.find((o) => o.letter === letter);
      if (tF) await clickOptionBadge(tF.b);
      await sleep(350);
      const qsEnd = await getQuizQuestions();
      const qE = qsEnd.find((x) => x.n === Number(n));
      const tE = qE && qE.options.find((o) => o.letter === letter);
      if (tE && tE.sel) return { ok: true, n: Number(n), letter };
    }
    return { ok: false, n: Number(n), letter };
  }

  async function setJudge(n, isTrue) { return await setSingleOrJudge(n, isTrue ? "A" : "B"); }

  /** Multi CheckBox clicks each desired option ONCE; verify visually afterwards (do not double-toggle). */
  async function clickMultiOptions(n, letters, opts = {}) {
    const up = letters.map((x) => String(x).toUpperCase());
    await ensureQuestionVisible(Number(n), up);
    const qs = await getQuizQuestions();
    const q = qs.find((x) => x.n === Number(n));
    if (!q) return { ok: false, why: "question not found" };
    const targets = q.options.filter((o) => up.includes(o.letter));
    for (const t of targets) { await clickOptionBadge(t.b); await sleep(opts.delayMs || 280); }
    return { ok: true, clicked: targets.map((t) => t.letter) };
  }

  async function getSelectionAudit(opts = {}) {
    const qs = await getQuizQuestions();
    const map = {}, missing = [];
    for (const q of qs) {
      if (q.type === "multi" && !opts.includeMultiUia) continue;
      map[q.n] = q.options.filter((o) => o.sel).map((o) => o.letter).join("");
      if (!map[q.n]) missing.push(q.n);
    }
    return { map, missingRadioQuestions: missing, multiQuestionNumbers: qs.filter((q) => q.type === "multi").map((q) => q.n), totalParsedQuestions: qs.length };
  }

  async function clickModalButtonByAutomationId(automationId) {
    const t = await getTree();
    const l = linesOf(t).find((x) => x.includes("automationId=\"" + automationId + "\"") && x.includes("Button"));
    if (!l) return false;
    const b = parseBounds(l);
    if (b) { await clickUiaRect(b); return true; }
    return false;
  }

  async function readScoreResult(tree) {
    const ls = linesOf(tree);
    let score = null;
    for (let i = 0; i < ls.length; i++) {
      if (ls[i].includes("\"最终成绩\"") || ls[i].includes("\"本次成绩\"")) {
        for (let j = i + 1; j <= Math.min(i + 6, ls.length - 1); j++) {
          const m = ls[j].match(/Text[^\n]*"(\d+(?:\.\d+)?)"/);
          if (m) { score = m[1]; break; }
        }
        if (score) break;
      }
    }
    return { ok: tree.includes("任务点已完成"), score, taskCompleted: tree.includes("任务点已完成") };
  }

  /** Safe submission: never confirms a 未做完 warning; polls modal & verifies result. */
  async function submitQuiz(opts = {}) {
    const pre = await getSelectionAudit();
    if (!opts.allowMissingRadio && pre.missingRadioQuestions.length) {
      return { ok: false, blockedLocally: true, missingRadioQuestions: pre.missingRadioQuestions };
    }
    const qs = await getQuizQuestions();
    if (qs.length) await scrollToQ(qs[qs.length - 1].n);
    await closeModal();
    let t = await getTree();
    let sl = linesOf(t).find((l) => /- \[[^\]]+\] Button "提交"/.test(l) && !l.includes("automationId=\"popok\""));
    if (!sl) return { ok: false, why: "submit button not found" };
    const sid = sl.match(/- \[([^\]]+)\]/)[1];
    try { await win.performAction(sid, "ScrollItem.ScrollIntoView"); } catch (e) {}
    await sleep(1000);
    t = await getTree();
    sl = linesOf(t).find((l) => /- \[[^\]]+\] Button "提交"/.test(l) && !l.includes("automationId=\"popok\""));
    if (sl) await clickUiaRect(parseBounds(sl));

    let modalT = null;
    for (let i = 0; i < 12; i++) {
      await sleep(2000);
      try {
        t = await getTree();
        if (t.includes("automationId=\"popok\"")) { modalT = t; break; }
        if (t.includes("任务点已完成") && t.includes("本次成绩")) return await readScoreResult(t);
      } catch (e) {}
    }
    if (!modalT) {
      try { await win.invoke(sid); } catch (e) {}
      for (let i = 0; i < 8; i++) {
        await sleep(2000);
        try {
          t = await getTree();
          if (t.includes("automationId=\"popok\"")) { modalT = t; break; }
          if (t.includes("任务点已完成")) return await readScoreResult(t);
        } catch (e) {}
      }
    }
    if (!modalT) return { ok: false, why: "confirm modal did not appear" };

    for (let round = 0; round < 5; round++) {
      const ls = linesOf(modalT);
      const msg = ls.filter((l) => l.includes("Text ") && (l.includes("未做完") || l.includes("确认提交")))
        .map((l) => (l.match(/"([^"]+)" = /) || [])[1]).filter(Boolean).join(" ");
      if (msg.includes("未做完")) {
        await clickModalButtonByAutomationId("popno");
        await sleep(1500);
        return { ok: false, cancelledIncomplete: true, missingWarning: msg };
      }
      await clickModalButtonByAutomationId("popok");
      for (let i = 0; i < 10; i++) {
        await sleep(2000);
        try {
          modalT = await getTree();
          if ((modalT.includes("任务点已完成") || modalT.includes("本次成绩") || modalT.includes("最终成绩")) && !modalT.includes("automationId=\"popok\"")) {
            return await readScoreResult(modalT);
          }
        } catch (e) {}
      }
      if (!modalT.includes("automationId=\"popok\"")) break;
    }
    try {
      const finalT = await getTree();
      if (finalT.includes("任务点已完成")) return await readScoreResult(finalT);
    } catch (e) {}
    return { ok: false, why: "submission not confirmed within budget" };
  }

  async function verifySectionsCompleted(labels = null, kindKeywords = ["视频", "章节测验"]) {
    try {
      const t0 = await getTree();
      const ref = t0.match(/- \[([^\]]+)\] Button "刷新"/);
      if (ref) await win.invoke(ref[1]);
    } catch (e) {}
    await sleep(11000);
    const t = await getTree();
    const items = linesOf(t).filter((l) => l.includes("ListItem \"") && kindKeywords.some((k) => l.includes(" " + k + "\"")))
      .map((l) => (l.match(/ListItem "([^"]+)"/) || [])[1]).filter(Boolean);
    const pending = items.filter((s) => /[1-9]\d*$/.test(s));
    const targetCheck = labels
      ? labels.every((label) => items.some((s) => s === label || s.startsWith(label + " ")))
      : items.length > 0;
    return { ok: targetCheck && pending.length === 0, items, pending };
  }

  return {
    getTree, closeModal, openSection,
    getVideoState, watchVideos,
    getQuizStructure, getQuizQuestions, scrollToQ, getSelectionAudit,
    setSingleOrJudge, setJudge, clickMultiOptions,
    submitQuiz, verifySectionsCompleted,
  };
}

/** Builds JSON payload compatible with scripts/audit_quiz_pixels.py (blue badge detection). */
export function buildPixelAuditPayload(questions, shot, rootRect, badgeOffsetX = 28) {
  const [rx, ry, rw, rh] = rootRect;
  return {
    screenshot: shot.path,
    questions: questions.map((q) => ({
      n: q.n,
      type: q.type,
      options: q.options.map((o) => ({
        letter: o.letter,
        role: o.role,
        uiaSel: !!o.sel,
        sx: Math.round((o.b[0] + badgeOffsetX - rx) * shot.width / rw),
        sy: Math.round((o.b[1] + o.b[3] / 2 - ry) * shot.height / rh),
      })),
    })),
  };
}
