/**
 * Equivalence tests: mobile/shared/protocol.ts (PWA vendored copy) must behave
 * identically to src/main/remote/protocol.ts (desktop source). Drift fails here.
 */
import assert from "node:assert/strict";

const desktop = await import("../src/main/remote/protocol.ts");
const shared = await import("../mobile/shared/protocol.ts");

// --- constants -----------------------------------------------------------------
assert.equal(shared.REMOTE_PROTOCOL_VERSION, desktop.REMOTE_PROTOCOL_VERSION);
assert.deepEqual([...shared.REMOTE_REQUEST_TYPES], [...desktop.REMOTE_REQUEST_TYPES]);

// --- makeEnvelope (fixed sentAt so both sides are comparable) --------------------
const cases = [
  ["projects.list", "s1"],
  ["thread.prompt", "sess-abc", { text: "hello" }],
  ["ui.respond", "s2", { id: "r9" }, { requestId: "req-1", threadId: "t7", seq: 42, sentAt: 1_700_000_000_000 }],
];
// sentAt 由各自实现取 Date.now()，两次调用跨过毫秒边界就会差 1ms（负载高时必现的抖动）。
// 这里只比「结构与其他字段是否逐字一致」，时间戳归一化掉（显式给了 sentAt 的 case 不受影响）。
const normalize = (envelope) => ({ ...envelope, sentAt: 0 });
for (const [type, sessionId, payload, extra] of cases) {
  const a = desktop.makeEnvelope(type, sessionId, payload, extra);
  const b = shared.makeEnvelope(type, sessionId, payload, extra);
  assert.deepEqual(normalize(b), normalize(a), `makeEnvelope(${type})`);
}

// --- parseEnvelope: valid inputs ---------------------------------------------------
const validSamples = [
  JSON.stringify({ v: 1, type: "projects.list", sessionId: "s1", sentAt: 5 }),
  JSON.stringify({ v: 1, type: "thread.event", sessionId: "s1", sentAt: 5, threadId: "t", seq: 3, payload: { kind: "x" } }),
  JSON.stringify({ v: 1, type: "ui.request", sessionId: "s1", sentAt: 5, requestId: "r", error: undefined, extraField: true }),
];
for (const raw of validSamples) {
  assert.deepEqual(shared.parseEnvelope(raw), desktop.parseEnvelope(raw), `parseEnvelope(${raw.slice(0, 40)}…)`);
}

// --- parseEnvelope: invalid inputs must raise the SAME error code -------------------
const invalidSamples = [
  "not json",
  JSON.stringify([1, 2, 3]), // not an object
  JSON.stringify({ v: 2, type: "x", sessionId: "s", sentAt: 1 }), // unsupported version
  JSON.stringify({ v: 1, type: "", sessionId: "s", sentAt: 1 }), // empty type
  JSON.stringify({ v: 1, type: "x".repeat(81), sessionId: "s", sentAt: 1 }), // type too long
  JSON.stringify({ v: 1, type: "x", sessionId: "", sentAt: 1 }), // empty session id
  JSON.stringify({ v: 1, type: "x", sessionId: "s".repeat(129), sentAt: 1 }), // session id too long
  JSON.stringify({ v: 1, type: "x", sessionId: "s", sentAt: 1.5 }), // non-integer timestamp
  JSON.stringify({ v: 1, type: "x", sessionId: "s", sentAt: 1, requestId: "r".repeat(129) }), // request id too long
  "x".repeat(2_000_001), // PAYLOAD_TOO_LARGE (checked before JSON parsing)
];
for (const raw of invalidSamples) {
  let desktopCode = null;
  try {
    desktop.parseEnvelope(raw);
  } catch (error) {
    assert.ok(error instanceof desktop.RemoteProtocolError, "desktop should throw RemoteProtocolError");
    desktopCode = error.code;
  }
  let sharedCode = null;
  try {
    shared.parseEnvelope(raw);
  } catch (error) {
    assert.ok(error instanceof shared.RemoteProtocolError, "shared should throw RemoteProtocolError");
    sharedCode = error.code;
  }
  assert.equal(sharedCode, desktopCode, `parseEnvelope error code for ${String(raw).slice(0, 40)}…`);
  assert.notEqual(desktopCode, null, `sample should be invalid: ${String(raw).slice(0, 40)}`);
}

// --- responseFor / errorFor -----------------------------------------------------------
const request = desktop.makeEnvelope("thread.prompt", "s1", { text: "hi" }, { requestId: "req-7", sentAt: 9 });
// responseFor/errorFor 的结果也带 `sentAt`，且各自取 Date.now() —— 两侧调用跨过毫秒边界就会差 1ms
// （并发跑测试时偶发）。与上面 makeEnvelope 同一处理：只比结构与其它字段。
const withoutSentAt = (envelope) => ({ ...envelope, sentAt: 0 });
assert.deepEqual(
  withoutSentAt(shared.responseFor(request, { ok: true })),
  withoutSentAt(desktop.responseFor(request, { ok: true })),
);
assert.deepEqual(
  withoutSentAt(shared.errorFor(request, "THREAD_BUSY", "busy")),
  withoutSentAt(desktop.errorFor(request, "THREAD_BUSY", "busy")),
);

console.log("pwa-shared protocol equivalence tests passed");

// --- 类型定义漂移哨兵 -----------------------------------------------------------------
// 上面比的是**函数行为**，类型 union / 接口字段的漂移它完全测不到（2026-10-19 记过一次
// 教训）。审批卡的 `pendingUiId` 就是这种：两边函数都正常，但只有一边声明了字段，
// 另一边读出来永远是 undefined → 手机端会一直挂着一张失效的卡片。
// 这里按源码文本比对接口块，必它两边同时存在（或同时不存在）。
{
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const ROOT = resolve(import.meta.dirname, "..");
  const read = (p) => readFileSync(resolve(ROOT, p), "utf8");

  // 可选字段写 `name?:`；必填字段（nextSeq）只写 `name:`，所以按「名字后跟 : 或 ?:」判。
  // String.raw 必需：普通模板字符串会把 \b 与 \s 吃成字面字符，正则直接报错。
  const FIELD_RE = (name) => new RegExp(String.raw`\b${name}\s*\??:`);
  const FIELDS = ["pendingUiId", "incremental", "nextSeq"];
  const desktopSrc = read("src/main/remote/protocol.ts");
  const sharedSrc = read("mobile/shared/protocol.ts");
  for (const field of FIELDS) {
    assert.ok(FIELD_RE(field).test(desktopSrc), `桌面协议缺少 ${field}`);
    assert.ok(FIELD_RE(field).test(sharedSrc), `PWA 协议副本缺少 ${field}（两边要同步）`);
  }

  // 安卓那份是 Kotlin，同样得有这个字段（否则手机永远读不到）。
  const kotlinSrc = read("mobile/app/app/src/main/java/com/mpi/app/protocol/ThreadModels.kt");
  assert.ok(kotlinSrc.includes("pendingUiId"), "安卓 ThreadSnapshotDto 缺少 pendingUiId");
  console.log("ok - 三端快照都带 pendingUiId（审批卡 resync 校对靠它）");
}

// --- widget 三件套（围栏解析 / CSP / 骨架）必须与桌面端逐字一致 ---------------
// 理由同 protocol.ts：这三份是「桌面认得出的面板手机上也要认得出」的唯一保证。
// 逐字节比对而不是行为比对——骨架是 600 行 JS，行为断言覆盖不全，直接比字节最省事。
{
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const ROOT = resolve(import.meta.dirname, "..");
  const HEADER_LINES = 3; // mobile/shared/*.ts 顶部有三行 vendored 说明

  for (const name of ["widget-fence", "widget-csp", "widget-sandbox"]) {
    const desktop = readFileSync(resolve(ROOT, "src/shared", `${name}.ts`), "utf8").replace(/\r\n/g, "\n");
    const vendorLines = readFileSync(resolve(ROOT, "mobile/shared", `${name}.ts`), "utf8")
      .replace(/\r\n/g, "\n")
      .split("\n");
    const vendored = vendorLines.slice(HEADER_LINES).join("\n");
    assert.equal(
      vendored,
      desktop,
      `mobile/shared/${name}.ts 与 src/shared/${name}.ts 不一致（改桌面版后要重新拷贝，不要单独改手机那份）`,
    );
    console.log(`ok - ${name} 两端逐字一致`);
  }
}
