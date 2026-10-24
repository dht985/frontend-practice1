// 本地开发入口：用 Node.js 直接跑 Hono，绕过 wrangler/miniflare 的端口绑定问题
// 部署到 Cloudflare Workers 时仍用 wrangler dev / wrangler deploy（走 src/index.js）
//
// 用法：node dev.js
// 环境变量从 .dev.vars 读取（和 wrangler 一致）

import { serve } from "@hono/node-server";
import app from "./src/index.js";

// 读取 .dev.vars（简单的 key=value 解析，和 wrangler 的 .dev.vars 格式一致）
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const devVarsPath = resolve(__dirname, ".dev.vars");
const env = {};
try {
  const text = readFileSync(devVarsPath, "utf-8");
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    env[key] = val;
  }
} catch {
  console.warn("⚠️  未找到 .dev.vars，请复制 .dev.vars.example 为 .dev.vars 并填入 key");
}

// 把 .dev.vars 的变量注入 process.env，让 index.js 能通过 fallback 读到
for (const [k, v] of Object.entries(env)) {
  process.env[k] = v;
}

const port = 8787;
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`🚀 本地开发服务器已启动：http://localhost:${info.port}`);
  console.log(`   健康检查：http://localhost:${port}/api/health`);
  console.log(`   聊天代理：http://localhost:${port}/api/chat`);
});
