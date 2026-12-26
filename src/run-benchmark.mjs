#!/usr/bin/env node
/**
 * Runs both TraceGuard `v1-buggy` and `v2-fixed` end-to-end with real @sentry/node
 * Agent Tracing + Conversations + MCP spans, flushes to Sentry, and prints the
 * Before-vs-After comparison table ready for the DEV.to Sentry Agent Tracing Challenge.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { flushSentry, initSentryTracing } from "./sentry-tracing.mjs";
import { runTraceGuardAudit } from "./agent.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const sentryStatus = initSentryTracing({
    dsn: process.env.SENTRY_DSN || "",
    release: "traceguard@2.0.0",
    environment: process.env.SENTRY_ENVIRONMENT || "sentry-challenge-live",
  });

  console.log("Sentry Tracing:", sentryStatus.enabled ? "LIVE DSN ENABLED" : sentryStatus.reason);

  const runId = Date.now().toString(36);
  const v1 = await runTraceGuardAudit({
    version: "v1-buggy",
    conversationId: `traceguard-v1-buggy-${runId}`,
  });

  const v2 = await runTraceGuardAudit({
    version: "v2-fixed",
    conversationId: `traceguard-v2-fixed-${runId}`,
  });

  await flushSentry(6000);

  const tokenReductionPct = Number((((v1.totalTokens - v2.totalTokens) / v1.totalTokens) * 100).toFixed(1));
  const latencyReductionPct = Number((((v1.durationMs - v2.durationMs) / Math.max(1, v1.durationMs)) * 100).toFixed(1));
  const toolReductionPct = Number((((v1.toolCalls - v2.toolCalls) / v1.toolCalls) * 100).toFixed(1));

  const summary = {
    generatedAt: new Date().toISOString(),
    sentrySent: sentryStatus.enabled,
    v1,
    v2,
    deltas: {
      tokenReductionPct,
      latencyReductionPct,
      toolReductionPct,
      silentRetriesEliminated: v1.retryCount - v2.retryCount,
    },
  };

  // Save latest benchmark snapshot for the static Trace Explorer UI
  const outPath = path.join(__dirname, "..", "docs", "benchmark-data.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));

  console.log("\n=== TraceGuard Before vs After (Sentry Agent Tracing) ===");
  console.log(`| Metric         | v1-buggy          | v2-fixed          | Improvement        |`);
  console.log(`|----------------|-------------------|-------------------|--------------------|`);
  console.log(`| Total Tokens   | ${String(v1.totalTokens).padEnd(17)} | ${String(v2.totalTokens).padEnd(17)} | -${tokenReductionPct}% |`);
  console.log(`| LLM Turns      | ${String(v1.llmTurns).padEnd(17)} | ${String(v2.llmTurns).padEnd(17)} | ${v1.llmTurns} -> ${v2.llmTurns} |`);
  console.log(`| Tool Calls     | ${String(v1.toolCalls).padEnd(17)} | ${String(v2.toolCalls).padEnd(17)} | -${toolReductionPct}% |`);
  console.log(`| Silent Retries | ${String(v1.retryCount).padEnd(17)} | ${String(v2.retryCount).padEnd(17)} | -${v1.retryCount - v2.retryCount} (100% fixed) |`);
  console.log(`| Duration (ms)  | ${String(v1.durationMs).padEnd(17)} | ${String(v2.durationMs).padEnd(17)} | -${latencyReductionPct}% |`);
  console.log(`| Est. Cost USD  | $${String(v1.estimatedCostUsd).padEnd(16)} | $${String(v2.estimatedCostUsd).padEnd(16)} | -${tokenReductionPct}% |`);
  console.log(`\nConversation IDs in Sentry:\n  v1: ${v1.conversationId}\n  v2: ${v2.conversationId}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
