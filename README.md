# TraceGuard — Catching Silent AI Agent Failures with Sentry Agent Tracing

Built for the **DEV.to Sentry Agent Tracing Challenge** (`#sentrychallenge`).

**Live Interactive Before vs. After Trace Explorer:** https://wildanhabibie.github.io/traceguard-sentry/

## What TraceGuard Demonstrates

TraceGuard is an open-source multi-turn **Dependency CVE & SPDX License Compliance Audit Agent** instrumented with the official `@sentry/node` SDK (OpenTelemetry `gen_ai.*` conventions + **Sentry Conversations** + nested **`mcp.server`** spans).

Both **`v1-buggy`** and **`v2-fixed`** produce the **exact same clean final answer** in console logs — yet Sentry Agent Tracing exposes 3 silent production bugs inside `v1-buggy`:

| Metric | `v1-buggy` (Before) | `v2-fixed` (After) | Improvement |
| --- | ---: | ---: | --- |
| **Total Tokens** | 159,311 | 344 | **-99.8%** |
| **LLM Turns** | 6 | 2 | **6 → 2** |
| **Tool Calls** | 21 | 12 | **-42.9%** |
| **Silent Retries** | 9 | 0 | **-9 (100% fixed)** |
| **End-to-End Duration** | 1,927 ms | 331 ms | **-82.8%** |
| **Est. Cost / Run** | \$0.023955 | \$0.000080 | **-99.8%** |

## Sentry AI Features Instrumented

- **AI Agents Dashboard & AI Spans:** `gen_ai.invoke_agent`, `gen_ai.chat`, `gen_ai.execute_tool` with `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.response.model`, and `gen_ai.request.messages`.
- **Sentry Conversations View:** Groups multi-turn LLM + tool activity via `gen_ai.conversation.id`.
- **Nested MCP Server Spans:** Emits `mcp.server` child spans under tool executions for external registry lookups.

## Quickstart

```bash
npm install
npm test
SENTRY_DSN="https://<key>@o<org>.ingest.sentry.io/<project>" npm run benchmark
```

## License

MIT
