/**
 * Sentry Agent Tracing + Conversations + MCP Monitoring Instrumentation.
 *
 * Uses official @sentry/node SDK with OTEL-shaped `gen_ai.*` attributes so every run
 * populates:
 *  - Dashboards -> AI Agents (Overview, Models, Tools)
 *  - Explore -> Traces -> AI Spans waterfall
 *  - Explore -> Agents -> Conversations (multi-turn transcript & cost sorting)
 *  - MCP tool server child spans (`mcp.server`) inside the same trace
 */

import * as Sentry from "@sentry/node";

let initialized = false;

export function initSentryTracing({
  dsn = process.env.SENTRY_DSN || "",
  release = "traceguard@2.0.0",
  environment = process.env.SENTRY_ENVIRONMENT || "hackathon-demo",
} = {}) {
  if (!dsn || !String(dsn).trim()) {
    return { enabled: false, reason: "SENTRY_DSN not set (running in local capture mode)" };
  }
  if (!initialized) {
    Sentry.init({
      dsn: String(dsn).trim(),
      release,
      environment,
      tracesSampleRate: 1.0,
      sendDefaultPii: true,
    });
    initialized = true;
  }
  return { enabled: true, dsn: String(dsn).trim() };
}

export async function flushSentry(timeoutMs = 5000) {
  if (!initialized) return true;
  return Sentry.flush(timeoutMs);
}

/**
 * Wrap a root multi-turn agent invocation (`gen_ai.invoke_agent`).
 */
export async function traceAgentInvocation({
  agentName,
  conversationId,
  model,
  versionTag,
  userPrompt,
}, fn) {
  return Sentry.startSpan(
    {
      op: "gen_ai.invoke_agent",
      name: `invoke_agent ${agentName}`,
      attributes: {
        "gen_ai.operation.name": "invoke_agent",
        "gen_ai.agent.name": agentName,
        "gen_ai.conversation.id": conversationId,
        "gen_ai.request.model": model,
        "gen_ai.system": "open_weight_harness",
        "traceguard.version": versionTag,
        "gen_ai.request.messages": JSON.stringify([{ role: "user", content: userPrompt }]),
      },
    },
    async (span) => {
      const result = await fn(span);
      if (span && result) {
        span.setAttribute("gen_ai.response.text", JSON.stringify([result.finalAnswer || ""]));
        span.setAttribute("gen_ai.usage.input_tokens", result.totalInputTokens || 0);
        span.setAttribute("gen_ai.usage.output_tokens", result.totalOutputTokens || 0);
        span.setAttribute("gen_ai.usage.total_tokens", (result.totalInputTokens || 0) + (result.totalOutputTokens || 0));
        span.setAttribute("traceguard.retry_count", result.retryCount || 0);
        span.setAttribute("traceguard.guardrail_triggered", Boolean(result.guardrailTriggered));
      }
      return result;
    },
  );
}

/**
 * Wrap an LLM reasoning turn (`gen_ai.chat`).
 */
export async function traceModelCall({
  model,
  conversationId,
  messages,
  turnNumber,
}, fn) {
  return Sentry.startSpan(
    {
      op: "gen_ai.chat",
      name: `chat ${model}`,
      attributes: {
        "gen_ai.operation.name": "chat",
        "gen_ai.system": "openai",
        "gen_ai.request.model": model,
        "gen_ai.conversation.id": conversationId,
        "gen_ai.request.messages": JSON.stringify(messages).slice(0, 14000),
        "traceguard.turn": turnNumber,
      },
    },
    async (span) => {
      const out = await fn(span);
      if (span && out) {
        span.setAttribute("gen_ai.response.model", out.model || model);
        span.setAttribute("gen_ai.response.text", JSON.stringify([out.content || ""]));
        span.setAttribute("gen_ai.usage.input_tokens", out.inputTokens || 0);
        span.setAttribute("gen_ai.usage.output_tokens", out.outputTokens || 0);
        span.setAttribute("gen_ai.usage.total_tokens", (out.inputTokens || 0) + (out.outputTokens || 0));
      }
      return out;
    },
  );
}

/**
 * Wrap an agent tool call (`gen_ai.execute_tool`) + nested MCP server span (`mcp.server`).
 */
export async function traceToolAndMcp({
  toolName,
  conversationId,
  toolInput,
  mcpMethod = "tools/call",
}, fn) {
  return Sentry.startSpan(
    {
      op: "gen_ai.execute_tool",
      name: `execute_tool ${toolName}`,
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": toolName,
        "gen_ai.tool.input": JSON.stringify(toolInput),
        "gen_ai.conversation.id": conversationId,
      },
    },
    async (toolSpan) => {
      return Sentry.startSpan(
        {
          op: "mcp.server",
          name: `${mcpMethod} ${toolName}`,
          attributes: {
            "mcp.method.name": mcpMethod,
            "mcp.tool.name": toolName,
            "mcp.transport": "stdio-local",
            "gen_ai.conversation.id": conversationId,
          },
        },
        async (mcpSpan) => {
          try {
            const output = await fn(toolSpan, mcpSpan);
            const serialized = JSON.stringify(output);
            toolSpan?.setAttribute("gen_ai.tool.output", serialized.slice(0, 8000));
            mcpSpan?.setAttribute("mcp.response.bytes", Buffer.byteLength(serialized, "utf8"));
            return output;
          } catch (err) {
            Sentry.captureException(err);
            toolSpan?.setStatus({ code: 2, message: "internal_error" });
            mcpSpan?.setStatus({ code: 2, message: "internal_error" });
            throw err;
          }
        },
      );
    },
  );
}
