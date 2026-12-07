/**
 * 真实浏览器冒烟：启动本地静态服务 + headless Chrome，等页面完成渲染后
 * 通过 CDP 读取 DOM，断言默认方案、门槛折叠区、无效开关隐藏等关键 UI。
 *
 * 运行：node scripts/browser-smoke.mjs
 * Chrome 路径可用 CHROME_BIN 指定；未指定时按平台常见路径查找。
 */
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml"
};

function chromeCandidates() {
  if (process.env.CHROME_BIN) return [process.env.CHROME_BIN];
  if (process.platform === "win32") {
    // 不写死盘符：按系统环境变量推导安装位置，跨机器可直接运行
    return [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA]
      .filter(Boolean)
      .map((dir) => path.join(dir, "Google", "Chrome", "Application", "chrome.exe"));
  }
  return ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];
}

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${label} 超时${lastError ? `：${lastError.message}` : ""}`);
}

function startServer() {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
    const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep) && file !== root) {
      res.writeHead(403).end("forbidden");
      return;
    }
    fs.readFile(file, (error, data) => {
      if (error) {
        res.writeHead(404).end("not found");
        return;
      }
      res.writeHead(200, { "content-type": mime[path.extname(file)] || "application/octet-stream" });
      res.end(data);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}/` });
    });
  });
}

function findChrome() {
  for (const candidate of chromeCandidates()) {
    if (candidate.includes("/") || candidate.includes("\\")) {
      if (fs.existsSync(candidate)) return candidate;
    } else {
      const result = spawnSync(candidate, ["--version"], { encoding: "utf8" });
      if (result.status === 0) return candidate;
    }
  }
  throw new Error(`未找到 Chrome/Chromium，请设置 CHROME_BIN。已尝试：${chromeCandidates().join(", ")}`);
}

function stopProcess(child) {
  if (!child || child.killed) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    child.kill("SIGKILL");
  }
}

async function connectCdp(wsUrl) {
  const socket = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });

  let id = 0;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  });

  return {
    socket,
    send(method, params = {}) {
      const messageId = ++id;
      return new Promise((resolve, reject) => {
        pending.set(messageId, { resolve, reject });
        socket.send(JSON.stringify({ id: messageId, method, params }));
      });
    }
  };
}

async function main() {
  const chrome = findChrome();
  const { server, baseUrl } = await startServer();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pension-browser-smoke-"));
  let child;
  let cdp;

  try {
    child = spawn(chrome, [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      baseUrl
    ], { stdio: "ignore" });

    const portFile = path.join(userDataDir, "DevToolsActivePort");
    const port = await waitFor(() => {
      if (!fs.existsSync(portFile)) return null;
      const firstLine = fs.readFileSync(portFile, "utf8").split(/\r?\n/)[0];
      return Number(firstLine) || null;
    }, 15000, "等待 Chrome 调试端口");

    const target = await waitFor(async () => {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await response.json();
      return targets.find((entry) => entry.type === "page" && String(entry.url).startsWith(baseUrl));
    }, 15000, "等待页面 target");

    cdp = await connectCdp(target.webSocketDebuggerUrl);
    await cdp.send("Runtime.enable");
    await new Promise((resolve) => setTimeout(resolve, 1200));

    const expression = `(async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      for (let i = 0; i < 120; i += 1) {
        if (document.querySelectorAll("#breakdownBody tr").length > 0) break;
        await wait(50);
      }
      const details = document.querySelector("#thresholdBasisBox details");
      return {
        rows: document.querySelectorAll("#breakdownBody tr").length,
        text: document.body.innerText,
        thresholdSummary: details?.querySelector("summary")?.textContent || "",
        thresholdOpen: details ? details.hasAttribute("open") : null,
        autoSplitHidden: document.querySelector("#autoSplitLabel")?.hidden ?? null,
        longCareerHidden: document.querySelector("#longCareerNote")?.hidden ?? null
      };
    })()`;

    let evaluated;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        evaluated = await cdp.send("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true
        });
        break;
      } catch (error) {
        if (!String(error.message).includes("Execution context") || attempt === 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    if (evaluated.exceptionDetails) {
      throw new Error(`页面脚本异常：${evaluated.exceptionDetails.text}`);
    }
    const result = evaluated.result.value;

    const problems = [];
    if (!(result.rows >= 3)) problems.push(`明细行数为 ${result.rows}，应至少 3 行`);
    if (!String(result.text).includes("11944.27")) problems.push("页面未出现默认合计 11944.27");
    if (!result.thresholdSummary.includes("门槛依据与例外")) problems.push("缺少门槛依据折叠区");
    if (result.thresholdOpen !== false) problems.push("门槛依据折叠区应默认收起");
    if (result.autoSplitHidden !== true) problems.push("账本模式下 autoSplit 开关应隐藏");
    if (result.longCareerHidden !== true) problems.push("默认方案不应显示长工龄说明");

    if (problems.length > 0) {
      throw new Error(`浏览器冒烟失败：\n- ${problems.join("\n- ")}`);
    }
    console.log(`browser smoke OK: rows=${result.rows}, total=11944.27, threshold collapsed`);
  } finally {
    try { cdp?.socket.close(); } catch {}
    stopProcess(child);
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
