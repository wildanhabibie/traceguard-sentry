import test from "node:test";
import assert from "node:assert/strict";

import { runTraceGuardAudit } from "../src/agent.mjs";

test("v1-buggy reproduces silent retry loops and context token explosion while still returning a clean answer", async () => {
  const v1 = await runTraceGuardAudit({
    version: "v1-buggy",
    conversationId: "test-v1",
    simulateLatency: false,
  });

  assert.equal(v1.version, "v1-buggy");
  assert.ok(v1.retryCount >= 9, `Expected >= 9 silent retries on empty CVE arrays, got ${v1.retryCount}`);
  assert.ok(v1.totalTokens > 50000, `Expected token explosion > 50k tokens, got ${v1.totalTokens}`);
  assert.match(v1.finalAnswer, /express@4\.18\.2/);
});

test("v2-fixed eliminates 100% of silent retries and cuts total tokens by >90%", async () => {
  const v1 = await runTraceGuardAudit({ version: "v1-buggy", conversationId: "cmp-v1", simulateLatency: false });
  const v2 = await runTraceGuardAudit({ version: "v2-fixed", conversationId: "cmp-v2", simulateLatency: false });

  assert.equal(v2.retryCount, 0);
  assert.equal(v2.llmTurns, 2);
  const reductionPct = ((v1.totalTokens - v2.totalTokens) / v1.totalTokens) * 100;
  assert.ok(reductionPct >= 90, `Expected >=90% token reduction, got ${reductionPct.toFixed(1)}%`);
  assert.equal(v2.findings.length, 4);
  assert.equal(v2.findings.find((f) => f.package === "gpl-pdf-kit@1.4.0").licenseOk, false);
});
