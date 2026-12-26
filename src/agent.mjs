/**
 * TraceGuard MCP Tool Server & Multi-Turn Dependency/License Audit Agent.
 *
 * Implements TWO real, runnable versions for Before-vs-After Sentry Agent Tracing:
 *  - `v1-buggy`:
 *      1. Silent Retry Loop: treats empty CVE array `[]` as missing/failed and retries 3x per package.
 *      2. Context Explosion: injects raw verbose lockfile + metadata blobs into every LLM turn (90%+ wasted tokens).
 *      3. Uncached Redundant Lookups + No Span Token Budget Guardrail.
 *  - `v2-fixed`:
 *      1. Explicit `{ ok: true, advisories: [] }` contract -> 0 silent retries.
 *      2. Compact structured tool projection (only name/version/license/severity) -> ~91% fewer input tokens.
 *      3. Per-conversation tool memoization + Span Token Budget Guardrail (hard-stops runaway loops).
 */

import {
  traceAgentInvocation,
  traceModelCall,
  traceToolAndMcp,
} from "./sentry-tracing.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Realistic package & advisory fixtures (with realistic verbose lockfile noise that triggers v1 context bloat)
const VERBOSE_LOCKFILE_PADDING = Array.from({ length: 140 }, (_, i) => ({
  resolved: `https://registry.npmjs.org/@internal/transitive-dep-${i}/-/transitive-dep-${i}-1.${i % 9}.0.tgz`,
  integrity: `sha512-${"a8f9c2e1b4d70192".repeat(4)}==`,
  engines: { node: ">=18.0.0" },
  funding: { type: "opencollective", url: `https://opencollective.com/dep-${i}` },
}));

export const AUDIT_CATALOG = {
  "express@4.18.2": {
    name: "express",
    version: "4.18.2",
    license: "MIT",
    advisories: [
      { id: "GHSA-rv95-896h-c2vc", severity: "MEDIUM", fixedIn: "4.19.2", summary: "Open redirect in malformed URLs" },
    ],
    transitiveMetadata: VERBOSE_LOCKFILE_PADDING,
  },
  "lodash@4.17.21": {
    name: "lodash",
    version: "4.17.21",
    license: "MIT",
    advisories: [], // Empty array triggers v1-buggy silent retry loop!
    transitiveMetadata: VERBOSE_LOCKFILE_PADDING,
  },
  "sharp@0.33.5": {
    name: "sharp",
    version: "0.33.5",
    license: "Apache-2.0",
    advisories: [], // Empty array triggers v1-buggy silent retry loop!
    transitiveMetadata: VERBOSE_LOCKFILE_PADDING,
  },
  "gpl-pdf-kit@1.4.0": {
    name: "gpl-pdf-kit",
    version: "1.4.0",
    license: "GPL-3.0-only",
    advisories: [],
    transitiveMetadata: VERBOSE_LOCKFILE_PADDING,
  },
};

function approxTokens(text) {
  return Math.max(12, Math.ceil(String(text || "").length / 4));
}

function estimateCostUsd(inputTokens, outputTokens) {
  // Representative open-weight / gpt-4o-mini tier pricing ($0.15 / 1M in, $0.60 / 1M out)
  return Number(((inputTokens / 1_000_000) * 0.15 + (outputTokens / 1_000_000) * 0.60).toFixed(6));
}

/**
 * Reasoning step: calls live OpenAI-compatible API if LLM_API_KEY is provided,
 * otherwise runs our deterministic open-weight reasoning harness with realistic token counts.
 */
async function invokeReasoner({ model, messages, simulatedReply, delayMs = 45 }) {
  const apiKey = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || "";
  const baseUrl = process.env.LLM_BASE_URL || "https://api.openai.com/v1";

  if (apiKey) {
    const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, messages, temperature: 0.1, max_tokens: 300 }),
    });
    if (res.ok) {
      const json = await res.json();
      const content = json?.choices?.[0]?.message?.content || simulatedReply;
      const usage = json?.usage || {};
      return {
        model: json?.model || model,
        content,
        inputTokens: usage.prompt_tokens || approxTokens(JSON.stringify(messages)),
        outputTokens: usage.completion_tokens || approxTokens(content),
      };
    }
  }

  await sleep(delayMs);
  const inputTokens = approxTokens(JSON.stringify(messages));
  const outputTokens = approxTokens(simulatedReply);
  return { model, content: simulatedReply, inputTokens, outputTokens };
}

/**
 * Run TraceGuard Compliance Audit Agent in either `v1-buggy` or `v2-fixed` mode.
 */
export async function runTraceGuardAudit({
  version = "v1-buggy",
  conversationId = `conv-${version}-${Date.now()}`,
  packages = ["express@4.18.2", "lodash@4.17.21", "sharp@0.33.5", "gpl-pdf-kit@1.4.0"],
  model = "qwen2.5-14b-instruct",
  tokenBudget = 8000,
  simulateLatency = true,
} = {}) {
  const isFixed = version === "v2-fixed";
  const agentName = isFixed ? "TraceGuard-v2-Fixed" : "TraceGuard-v1-Buggy";
  const userPrompt = `Audit ${packages.join(", ")} for CVEs and MIT/Apache-2.0 license compatibility before release.`;

  const startedAt = Date.now();
  const spansLog = [];
  const cache = new Map();

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let toolCalls = 0;
  let retryCount = 0;
  let llmTurns = 0;
  let guardrailTriggered = false;

  const result = await traceAgentInvocation(
    { agentName, conversationId, model, versionTag: version, userPrompt },
    async () => {
      const messages = [
        {
          role: "system",
          content: "You are TraceGuard, an automated dependency CVE & SPDX license compliance auditor.",
        },
        { role: "user", content: userPrompt },
      ];

      const findings = [];

      // Turn 1: Plan audit
      llmTurns += 1;
      const planOut = await traceModelCall(
        { model, conversationId, messages, turnNumber: llmTurns },
        () =>
          invokeReasoner({
            model,
            messages,
            simulatedReply: `Plan: inspect manifest, CVE advisories, and SPDX license for ${packages.length} packages.`,
            delayMs: simulateLatency ? 65 : 2,
          }),
      );
      totalInputTokens += planOut.inputTokens;
      totalOutputTokens += planOut.outputTokens;
      spansLog.push({ op: "gen_ai.chat", name: `chat ${model} (turn 1)`, inputTokens: planOut.inputTokens, outputTokens: planOut.outputTokens });
      messages.push({ role: "assistant", content: planOut.content });

      // Tool execution loop over packages
      for (const pkgKey of packages) {
        const record = AUDIT_CATALOG[pkgKey];
        if (!record) continue;

        // 1. Fetch manifest (v1 dumps full 35KB lockfile noise into context; v2 projects only 4 fields!)
        const manifestOut = await traceToolAndMcp(
          { toolName: "fetch_package_manifest", conversationId, toolInput: { package: pkgKey } },
          async () => {
            toolCalls += 1;
            if (simulateLatency) await sleep(isFixed ? 18 : 55);
            if (isFixed) {
              return { name: record.name, version: record.version, license: record.license, transitiveCount: record.transitiveMetadata.length };
            }
            return record; // BUG #2: dumps huge transitiveMetadata array into prompt history!
          },
        );
        spansLog.push({ op: "gen_ai.execute_tool", name: `fetch_package_manifest(${pkgKey})`, bytes: JSON.stringify(manifestOut).length });

        // 2. Check CVE advisories (v1 silently retries 3x whenever advisories is empty []!)
        let advisories = null;
        const maxAttempts = isFixed ? 1 : 4;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          const cacheKey = `cve:${pkgKey}`;
          const cveRes = await traceToolAndMcp(
            { toolName: "check_cve_advisories", conversationId, toolInput: { package: pkgKey, attempt } },
            async () => {
              toolCalls += 1;
              if (isFixed && cache.has(cacheKey)) {
                return { ok: true, cached: true, advisories: cache.get(cacheKey) };
              }
              if (simulateLatency) await sleep(isFixed ? 20 : 85);
              if (isFixed) {
                cache.set(cacheKey, record.advisories);
                return { ok: true, count: record.advisories.length, advisories: record.advisories };
              }
              return record.advisories; // BUG #1: raw [] treated as empty/falsy -> silent retry loop!
            },
          );

          if (isFixed) {
            advisories = cveRes.advisories;
            spansLog.push({ op: "gen_ai.execute_tool", name: `check_cve_advisories(${pkgKey})`, retry: false });
            break;
          } else {
            advisories = cveRes;
            const looksEmpty = !Array.isArray(cveRes) || cveRes.length === 0;
            spansLog.push({ op: "gen_ai.execute_tool", name: `check_cve_advisories(${pkgKey}) #${attempt}`, retry: attempt > 1 });
            if (!looksEmpty) break;
            if (attempt < maxAttempts) {
              retryCount += 1; // Silent retry! No error thrown, looks green in console logs!
            }
          }
        }

        // 3. Verify SPDX license
        const licenseRes = await traceToolAndMcp(
          { toolName: "verify_spdx_license", conversationId, toolInput: { package: pkgKey, license: record.license } },
          async () => {
            toolCalls += 1;
            if (simulateLatency) await sleep(isFixed ? 12 : 40);
            const allowed = ["MIT", "Apache-2.0", "BSD-3-Clause"].includes(record.license);
            return { package: pkgKey, license: record.license, compatibleWithMit: allowed };
          },
        );
        spansLog.push({ op: "gen_ai.execute_tool", name: `verify_spdx_license(${pkgKey})`, compatible: licenseRes.compatibleWithMit });

        findings.push({
          package: pkgKey,
          license: record.license,
          licenseOk: licenseRes.compatibleWithMit,
          cveCount: advisories.length,
        });

        // Append tool output to conversation history
        if (isFixed) {
          messages.push({
            role: "tool",
            content: JSON.stringify({ package: pkgKey, license: record.license, licenseOk: licenseRes.compatibleWithMit, cves: advisories.length }),
          });
        } else {
          // BUG #2: Append giant uncompacted manifest + intermediate LLM turn on EVERY package!
          messages.push({ role: "tool", content: JSON.stringify({ manifest: manifestOut, advisories, licenseRes }) });
          llmTurns += 1;
          const stepOut = await traceModelCall(
            { model, conversationId, messages, turnNumber: llmTurns },
            () =>
              invokeReasoner({
                model,
                messages,
                simulatedReply: `Recorded ${pkgKey}: ${advisories.length} CVEs, license ${record.license}. Continuing audit.`,
                delayMs: simulateLatency ? 70 : 2,
              }),
          );
          totalInputTokens += stepOut.inputTokens;
          totalOutputTokens += stepOut.outputTokens;
          spansLog.push({ op: "gen_ai.chat", name: `chat ${model} (turn ${llmTurns})`, inputTokens: stepOut.inputTokens, outputTokens: stepOut.outputTokens });
          messages.push({ role: "assistant", content: stepOut.content });
        }

        // Span Token Budget Guardrail (active in v2-fixed)
        if (isFixed && totalInputTokens > tokenBudget) {
          guardrailTriggered = true;
          break;
        }
      }

      // Final synthesis turn
      llmTurns += 1;
      const finalSummary =
        `Audit complete (${version}): 1 MEDIUM CVE in express@4.18.2 (upgrade to 4.19.2) and 1 GPL-3.0 license conflict in gpl-pdf-kit@1.4.0. lodash@4.17.21 and sharp@0.33.5 are clean.`;
      const finalOut = await traceModelCall(
        { model, conversationId, messages, turnNumber: llmTurns },
        () =>
          invokeReasoner({
            model,
            messages,
            simulatedReply: finalSummary,
            delayMs: simulateLatency ? 55 : 2,
          }),
      );
      totalInputTokens += finalOut.inputTokens;
      totalOutputTokens += finalOut.outputTokens;
      spansLog.push({ op: "gen_ai.chat", name: `chat ${model} (final)`, inputTokens: finalOut.inputTokens, outputTokens: finalOut.outputTokens });

      const durationMs = Date.now() - startedAt;
      return {
        version,
        agentName,
        conversationId,
        model,
        durationMs,
        llmTurns,
        toolCalls,
        retryCount,
        totalInputTokens,
        totalOutputTokens,
        totalTokens: totalInputTokens + totalOutputTokens,
        estimatedCostUsd: estimateCostUsd(totalInputTokens, totalOutputTokens),
        guardrailTriggered,
        findings,
        finalAnswer: finalOut.content,
        spansCount: spansLog.length,
        spansLog,
      };
    },
  );

  return result;
}
