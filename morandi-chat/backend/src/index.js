// morandi-chat 后端：API 代理
// 核心职责：把模型服务商的 API key 收到服务端，前端不再暴露 key
// 关键技术点：SSE 流式响应透传（fetch 上游拿 ReadableStream，直接作为 Response body 返回）

import { Hono } from "hono";
import { cors } from "hono/cors";

const app = new Hono();

// 兼容 Workers 环境（c.env）和 Node 开发环境（process.env fallback）
const getEnv = (c, key) => c.env?.[key] || process.env[key];

// CORS：允许前端跨域访问
// 开发：vite 本地 5173；生产：GitHub Pages
app.use(
  "/api/*",
  cors({
    origin: ["http://localhost:5173", "https://dht985.github.io"],
    allowHeaders: ["Content-Type", "Authorization"],
    allowMethods: ["GET", "POST", "OPTIONS"],
  })
);

// 可选鉴权：如果环境变量设了 ACCESS_TOKEN，校验请求头；没设就放行（开发期方便）
// 后续多设备同步时会用上，第一阶段先留接口
app.use("/api/*", async (c, next) => {
  const token = getEnv(c, "ACCESS_TOKEN");
  if (!token) return next();
  const auth = c.req.header("Authorization") || "";
  if (auth !== `Bearer ${token}`) {
    return c.json({ error: "未授权" }, 401);
  }
  return next();
});

// 健康检查
app.get("/api/health", (c) => c.json({ ok: true, time: Date.now() }));

// 核心：聊天代理
// 前端 POST /api/chat，body 是 OpenAI 格式（model/messages/stream/tools 等，不含 key）
// 服务端注入 key，转发到模型服务商，SSE 流式透传回浏览器
app.post("/api/chat", async (c) => {
  const body = await c.req.json();
  const apiKey = getEnv(c, "MODEL_API_KEY");
  const baseURL = getEnv(c, "MODEL_BASE_URL") || "https://api.moonshot.cn/v1";

  if (!apiKey) {
    return c.json({ error: "服务端未配置 MODEL_API_KEY" }, 500);
  }

  const upstream = await fetch(`${baseURL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  // 上游非 2xx：把错误透传给前端（截断防止超长）
  if (!upstream.ok) {
    const text = await upstream.text();
    return c.json(
      { error: `上游错误 (${upstream.status})`, detail: text.slice(0, 500) },
      upstream.status
    );
  }

  // SSE 流式透传：直接把上游的 ReadableStream 作为响应体
  // 这是整个代理最关键的一行——Workers 的 fetch 返回的 body 本身就是 ReadableStream
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
});

// 联网搜索工具声明代理（Kimi Formula）
// 前端原本直发 GET {baseURL}/formulas/moonshot/web-search:latest/tools
app.get("/api/tools", async (c) => {
  const apiKey = getEnv(c, "MODEL_API_KEY");
  const baseURL = getEnv(c, "MODEL_BASE_URL") || "https://api.moonshot.cn/v1";
  if (!apiKey) return c.json({ error: "服务端未配置 MODEL_API_KEY" }, 500);

  const resp = await fetch(`${baseURL}/formulas/moonshot/web-search:latest/tools`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const data = await resp.json();
  return c.json(data, resp.status);
});

// 联网搜索执行代理（Kimi Fiber）
// 前端原本直发 POST {baseURL}/formulas/moonshot/web-search:latest/fibers
app.post("/api/fibers", async (c) => {
  const body = await c.req.json();
  const apiKey = getEnv(c, "MODEL_API_KEY");
  const baseURL = getEnv(c, "MODEL_BASE_URL") || "https://api.moonshot.cn/v1";
  if (!apiKey) return c.json({ error: "服务端未配置 MODEL_API_KEY" }, 500);

  const resp = await fetch(`${baseURL}/formulas/moonshot/web-search:latest/fibers`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });
  const data = await resp.json();
  return c.json(data, resp.status);
});

export default app;
