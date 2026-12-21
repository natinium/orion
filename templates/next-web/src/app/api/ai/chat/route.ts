import { createOpenAI } from "@ai-sdk/openai";
import { buildUserPrompt } from "@json-render/core";
import { convertToModelMessages, streamText, type UIMessage } from "ai";
import { authDal } from "@/lib/auth";
import { AI_CATALOG_SYSTEM_PROMPT, aiCatalog } from "@/lib/ai/catalog";

/**
 * AI chat endpoint (AI SDK 7 + json-render catalog prompt).
 *
 * Offline determinism: without `OPENAI_API_KEY` the route streams a
 * fixed-shape UIMessage SSE response describing the catalog — builds, unit
 * tests and E2E never depend on a live model. With a key it calls the
 * configured OpenAI model with the json-render system prompt.
 */

interface ChatRequestBody {
  readonly messages: UIMessage[];
}

function lastUserText(messages: readonly UIMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") {
      continue;
    }
    const text = message.parts
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join(" ");
    if (text.trim().length > 0) {
      return text;
    }
  }
  return "";
}

function deterministicMockResponse(reply: string): Response {
  const chunks: readonly string[] = [
    "data: " + JSON.stringify({ type: "start" }) + "\n\n",
    "data: " + JSON.stringify({ id: "mock-0", type: "text-start" }) + "\n\n",
    "data: " + JSON.stringify({ delta: reply, id: "mock-0", type: "text-delta" }) + "\n\n",
    "data: " + JSON.stringify({ id: "mock-0", type: "text-end" }) + "\n\n",
    "data: " + JSON.stringify({ type: "finish" }) + "\n\n",
    "data: [DONE]\n\n",
  ];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "x-vercel-ai-ui-message-stream": "v1",
    },
  });
}

export async function POST(request: Request): Promise<Response> {
  const sessionResult = await authDal.getSession(new Headers(request.headers));
  if (!sessionResult.ok || sessionResult.data === null) {
    return Response.json(
      { error: { code: "AUTH_UNAUTHORIZED", message: "Chat requires a session." } },
      { status: 401 },
    );
  }

  let body: ChatRequestBody;
  try {
    body = (await request.json()) as ChatRequestBody;
  } catch {
    return Response.json(
      { error: { code: "CONFIG_INVALID", message: "Malformed JSON body." } },
      {
        status: 400,
      },
    );
  }

  const prompt = lastUserText(body.messages ?? []);
  const userPrompt = buildUserPrompt({
    maxPromptLength: 2_000,
    prompt: prompt.length > 0 ? prompt : "Summarize the available UI capabilities.",
  });

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return deterministicMockResponse(
      `[orion offline mode] Catalog components: ${aiCatalog.componentNames.join(", ")}. ` +
        `You asked: ${userPrompt.slice(0, 200)}`,
    );
  }

  const openai = createOpenAI({ apiKey });
  const result = streamText({
    messages: await convertToModelMessages(body.messages ?? []),
    model: openai("gpt-5-mini"),
    system: AI_CATALOG_SYSTEM_PROMPT,
  });
  return result.toUIMessageStreamResponse();
}
