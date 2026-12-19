import "dotenv/config";
import OpenAI from "openai";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve } from "node:path";

const clientDirectory = resolve(process.cwd(), "dist", "client");
const port = Number.parseInt(process.env.PORT ?? "3000", 10);
const agentInstructions =
  "You are a task-oriented assistant. For multi-step requests, briefly state a concise plan, then carry it out. Use the safe built-in tools when useful and summarize any tool actions in your answer. The tools only calculate, count words, and read the current date/time; they do not change files, contact people, or affect external systems. Never claim to have performed a persistent or external action. If asked to perform one, explain what you would do and ask for explicit confirmation, noting that this app does not currently have a tool to perform it.";
const agentTools: OpenAI.Responses.FunctionTool[] = [
  {
    type: "function",
    name: "calculate",
    description:
      "Evaluate a basic arithmetic expression using decimals, parentheses, +, -, *, /, and %. Use this for calculations rather than mental arithmetic.",
    parameters: {
      type: "object",
      properties: { expression: { type: "string", maxLength: 256 } },
      required: ["expression"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    type: "function",
    name: "count_words",
    description: "Count the words and characters in a supplied text.",
    parameters: {
      type: "object",
      properties: { text: { type: "string", maxLength: 4_000 } },
      required: ["text"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    type: "function",
    name: "get_current_datetime",
    description: "Read the current date and time in UTC.",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    strict: true,
  },
];
const contentTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function sendJson(
  response: import("node:http").ServerResponse,
  statusCode: number,
  body:
    | { error: string }
    | { translation: string }
    | { text: string; steps: AgentStep[] },
): void {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

type AgentStep = {
  tool: string;
  summary: string;
};

function calculate(expression: string): number {
  const tokens: string[] = [];
  let offset = 0;
  const tokenPattern = /(?:\d+(?:\.\d*)?|\.\d+|[()+\-*/%])/y;

  while (offset < expression.length) {
    if (/\s/.test(expression[offset])) {
      offset += 1;
      continue;
    }

    tokenPattern.lastIndex = offset;
    const match = tokenPattern.exec(expression);
    if (!match) {
      throw new Error("The expression contains an unsupported character.");
    }
    tokens.push(match[0]);
    offset = tokenPattern.lastIndex;
  }

  let position = 0;

  function parsePrimary(): number {
    const token = tokens[position];
    if (token === "(") {
      position += 1;
      const value = parseExpression();
      if (tokens[position] !== ")") {
        throw new Error("The expression has unmatched parentheses.");
      }
      position += 1;
      return value;
    }

    if (!token || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(token)) {
      throw new Error("The expression is incomplete or invalid.");
    }
    position += 1;
    return Number(token);
  }

  function parseUnary(): number {
    if (tokens[position] === "+") {
      position += 1;
      return parseUnary();
    }
    if (tokens[position] === "-") {
      position += 1;
      return -parseUnary();
    }
    return parsePrimary();
  }

  function parseTerm(): number {
    let value = parseUnary();
    while (["*", "/", "%"].includes(tokens[position])) {
      const operator = tokens[position];
      position += 1;
      const right = parseUnary();
      if ((operator === "/" || operator === "%") && right === 0) {
        throw new Error("Division by zero is not allowed.");
      }
      value =
        operator === "*"
          ? value * right
          : operator === "/"
            ? value / right
            : value % right;
    }
    return value;
  }

  function parseExpression(): number {
    let value = parseTerm();
    while (tokens[position] === "+" || tokens[position] === "-") {
      const operator = tokens[position];
      position += 1;
      const right = parseTerm();
      value = operator === "+" ? value + right : value - right;
    }
    return value;
  }

  if (tokens.length === 0) {
    throw new Error("Enter an arithmetic expression.");
  }
  const result = parseExpression();
  if (position !== tokens.length || !Number.isFinite(result)) {
    throw new Error("The expression is invalid or too large.");
  }
  return result;
}

async function executeAgentTool(
  name: string,
  rawArguments: string,
): Promise<{ output: string; summary: string }> {
  let args: unknown;
  try {
    args = JSON.parse(rawArguments);
  } catch {
    throw new Error(`The ${name} tool received invalid arguments.`);
  }

  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    throw new Error(`The ${name} tool received invalid arguments.`);
  }

  if (
    name === "calculate" &&
    "expression" in args &&
    typeof args.expression === "string" &&
    args.expression.length <= 256
  ) {
    const value = calculate(args.expression);
    return {
      output: JSON.stringify({ result: value }),
      summary: `${args.expression} = ${value}`,
    };
  }

  if (
    name === "count_words" &&
    "text" in args &&
    typeof args.text === "string" &&
    args.text.length <= 4_000
  ) {
    const words = args.text.trim() ? args.text.trim().split(/\s+/).length : 0;
    const characters = args.text.length;
    return {
      output: JSON.stringify({ words, characters }),
      summary: `${words} words, ${characters} characters`,
    };
  }

  if (name === "get_current_datetime" && Object.keys(args).length === 0) {
    const dateTime = new Date().toISOString();
    return {
      output: JSON.stringify({ dateTime }),
      summary: `Current date and time (UTC): ${dateTime}`,
    };
  }

  throw new Error(`The ${name} tool received unsupported arguments.`);
}

async function handleTranslation(
  request: import("node:http").IncomingMessage,
  response: import("node:http").ServerResponse,
): Promise<void> {
  let rawBody = "";
  request.setEncoding("utf8");

  try {
    for await (const chunk of request) {
      rawBody += chunk;
      if (Buffer.byteLength(rawBody, "utf8") > 12_000) {
        sendJson(response, 413, { error: "The text is too large to translate." });
        return;
      }
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      sendJson(response, 400, { error: "The request was not valid JSON." });
      return;
    }

    if (
      typeof body !== "object" ||
      body === null ||
      !("text" in body) ||
      typeof body.text !== "string"
    ) {
      sendJson(response, 400, { error: "Enter text to translate." });
      return;
    }

    const direction =
      "direction" in body ? body.direction : "hindi-to-english";
    if (
      direction !== "hindi-to-english" &&
      direction !== "english-to-marathi"
    ) {
      sendJson(response, 400, { error: "Choose a supported translation direction." });
      return;
    }

    const text = body.text.trim();
    if (!text || text.length > 4_000) {
      sendJson(response, 400, {
        error: "Your text must be between 1 and 4,000 characters.",
      });
      return;
    }

    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      sendJson(response, 500, {
        error: "Set OPENAI_API_KEY in your .env file, then restart the app.",
      });
      return;
    }

    const client = new OpenAI({ apiKey });
    const result = await client.responses.create({
      model: "gpt-4.1-mini",
      instructions:
        direction === "english-to-marathi"
          ? "Translate the user's English text into clear, natural Marathi written in Devanagari. Preserve the original meaning, tone, names, and formatting. Return only the Marathi translation, without explanations or quotation marks."
          : "Translate the user's Hindi text into clear, natural English. Preserve the original meaning, tone, names, and formatting. Return only the English translation, without explanations or quotation marks.",
      input: text,
    });

    const translation = result.output_text.trim();
    if (!translation) {
      sendJson(response, 502, {
        error: "No translation was returned. Please try again.",
      });
      return;
    }

    sendJson(response, 200, { translation });
  } catch (error) {
    console.error("Translation request failed:", error);
    sendJson(response, 502, {
      error: "Translation failed. Check your API key and connection, then try again.",
    });
  }
}

async function handleChat(
  request: import("node:http").IncomingMessage,
  response: import("node:http").ServerResponse,
): Promise<void> {
  let rawBody = "";
  request.setEncoding("utf8");

  try {
    for await (const chunk of request) {
      rawBody += chunk;
      if (Buffer.byteLength(rawBody, "utf8") > 52_000) {
        sendJson(response, 413, { error: "Your message is too long." });
        return;
      }
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      sendJson(response, 400, { error: "The request was not valid JSON." });
      return;
    }

    if (
      typeof body !== "object" ||
      body === null ||
      !("messages" in body) ||
      !Array.isArray(body.messages)
    ) {
      sendJson(response, 400, { error: "Enter a message and try again." });
      return;
    }

    const messages = body.messages;
    if (messages.length === 0 || messages.length > 3) {
      sendJson(response, 400, {
        error: "Send up to three recent messages, ending with your message.",
      });
      return;
    }

    let totalCharacters = 0;
    const input: Array<{ role: "user" | "assistant"; content: string }> = [];
    for (const message of messages) {
      if (
        typeof message !== "object" ||
        message === null ||
        !("role" in message) ||
        (message.role !== "user" && message.role !== "assistant") ||
        !("text" in message) ||
        typeof message.text !== "string" ||
        !message.text.trim() ||
        message.text.length > 4_000
      ) {
        sendJson(response, 400, { error: "A conversation message was invalid." });
        return;
      }
      totalCharacters += message.text.length;
      input.push({ role: message.role, content: message.text });
    }

    if (input[input.length - 1].role !== "user" || totalCharacters > 12_000) {
      sendJson(response, 400, {
        error:
          "The conversation must end with your message and be under 12,000 characters.",
      });
      return;
    }

    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      sendJson(response, 500, {
        error: "Set OPENAI_API_KEY in your .env file, then restart the app.",
      });
      return;
    }

    const client = new OpenAI({ apiKey });
    const steps: AgentStep[] = [];
    let result = await client.responses.create({
      model: "gpt-4.1-mini",
      instructions: agentInstructions,
      input,
      tools: agentTools,
    });

    for (let round = 0; round < 5; round += 1) {
      const calls = result.output.filter((item) => item.type === "function_call");
      if (calls.length === 0) break;
      if (steps.length + calls.length > 8) {
        sendJson(response, 502, {
          error:
            "The agent reached its safe tool-use limit. Try splitting your request into smaller steps.",
        });
        return;
      }

      const outputs = [];
      for (const call of calls) {
        const executed = await executeAgentTool(call.name, call.arguments);
        steps.push({ tool: call.name, summary: executed.summary });
        outputs.push({
          type: "function_call_output" as const,
          call_id: call.call_id,
          output: executed.output,
        });
      }

      result = await client.responses.create({
        model: "gpt-4.1-mini",
        previous_response_id: result.id,
        input: outputs,
      });

      if (round === 4 && result.output.some((item) => item.type === "function_call")) {
        sendJson(response, 502, {
          error:
            "The agent reached its safe tool-use limit. Try splitting your request into smaller steps.",
        });
        return;
      }
    }

    const text = result.output_text.trim();
    if (!text) {
      sendJson(response, 502, { error: "The agent did not return a response. Please try again." });
      return;
    }
    sendJson(response, 200, { text, steps });
  } catch (error) {
    console.error("Chat request failed:", error);
    sendJson(response, 502, {
      error: "The request failed. Check your API key and connection, then try again.",
    });
  }
}

async function serveClient(
  pathname: string,
  response: import("node:http").ServerResponse,
): Promise<void> {
  let requestedPath: string;
  try {
    requestedPath = decodeURIComponent(pathname);
  } catch {
    response.writeHead(400);
    response.end("Invalid path");
    return;
  }

  const filePath = resolve(
    clientDirectory,
    requestedPath === "/" ? "index.html" : `.${requestedPath}`,
  );
  const pathFromClient = relative(clientDirectory, filePath);
  if (pathFromClient.startsWith("..") || isAbsolute(pathFromClient)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  try {
    const content = await readFile(filePath);
    response.writeHead(200, {
      "Content-Type": contentTypes[extname(filePath)] ?? "application/octet-stream",
      "Cache-Control": extname(filePath) === ".html" ? "no-cache" : "public, max-age=3600",
    });
    response.end(content);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT" &&
      !extname(requestedPath)
    ) {
      try {
        const index = await readFile(resolve(clientDirectory, "index.html"));
        response.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-cache",
        });
        response.end(index);
        return;
      } catch (indexError) {
        console.error("Unable to serve the frontend. Run the production build first:", indexError);
        response.writeHead(500);
        response.end("Unable to load the app. Run npm run build first.");
        return;
      }
    }

    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      response.writeHead(404);
      response.end("Not found");
      return;
    }

    console.error("Unable to serve the frontend:", error);
    response.writeHead(500);
    response.end("Unable to load the app.");
  }
}

const server = createServer(async (request, response) => {
  const pathname = new URL(
    request.url ?? "/",
    `http://${request.headers.host ?? "localhost"}`,
  ).pathname;

  if (pathname === "/api/translate" && request.method === "POST") {
    await handleTranslation(request, response);
    return;
  }

  if (pathname === "/api/translate") {
    response.writeHead(405, { Allow: "POST" });
    response.end();
    return;
  }

  if (pathname === "/api/chat" && request.method === "POST") {
    await handleChat(request, response);
    return;
  }

  if (pathname === "/api/chat") {
    response.writeHead(405, { Allow: "POST" });
    response.end();
    return;
  }

  if (request.method === "GET" && !pathname.startsWith("/api/")) {
    await serveClient(pathname, response);
    return;
  }

  response.writeHead(404);
  response.end("Not found");
});

server.listen(port, () => {
  console.log(`Hindi to English translator API ready at http://localhost:${port}`);
});

server.on("error", (error) => {
  console.error("Unable to start the server:", error);
  process.exitCode = 1;
});
