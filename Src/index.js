
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const MODELS = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
];

const MAX_BODY_SIZE = 100000;
const MAX_MESSAGES = 30;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}

function needsSearch(message) {
  return /\b(search|latest|today|current|news|weather|price|score|2026|find online)\b/i.test(message);
}

async function searchWeb(query, apiKey) {
  if (!apiKey) return null;

  try {
    const response = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        api_key: "tvly-1EOlE7-NcMxNeMHABWs4U4qYFdYbvTHkDARmPDTYGDj9p6GKH",
        query,
        search_depth: "basic",
        max_results: 5,
        include_answer: true,
      }),
    });

    if (!response.ok) return null;

    const data = await response.json();
    return data.answer || (data.results || [])
      .map(item => `${item.title}: ${item.content}`)
      .join("\n\n");
  } catch {
    return null;
  }
}

async function askGroq(messages, env) {
  let lastError = "AI service unavailable";

  for (const model of MODELS) {
    try {
      const response = await fetch(
        "https://api.groq.com/openai/v1/chat/completions",
        {
          method: "POST",
          headers: {
            "Authorization": "Bearer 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",`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            messages,
            temperature: 0.7,
            max_tokens: 2048,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        lastError = data.error?.message || `Groq error ${response.status}`;
        continue;
      }

      return data.choices?.[0]?.message?.content || "No response received.";
    } catch (error) {
      lastError = error.message;
    }
  }

  throw new Error(lastError);
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: corsHeaders,
      });
    }

    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return json({
        status: "online",
        message: "Shadow Born AI backend is running",
        groqConfigured: Boolean(env.GROQ_API_KEY),
        tavilyConfigured: Boolean(env.TAVILY_API_KEY),
      });
    }

    if (request.method !== "POST" || url.pathname !== "/api/chat") {
      return json({ error: "Endpoint not found" }, 404);
    }

    if (!env.GROQ_API_KEY) {
      return json({ error: "Groq API key is not configured." }, 500);
    }

    try {
      const contentLength = Number(request.headers.get("Content-Length") || 0);

      if (contentLength > MAX_BODY_SIZE) {
        return json({ error: "Request is too large." }, 413);
      }

      const rawBody = await request.text();

      if (rawBody.length > MAX_BODY_SIZE) {
        return json({ error: "Request is too large." }, 413);
      }

      const body = JSON.parse(rawBody);

      let messages = Array.isArray(body.messages)
        ? body.messages
        : [];

      if (!messages.length && body.message) {
        messages = [{ role: "user", content: body.message }];
      }

      messages = messages
        .filter(m =>
          m &&
          ["user", "assistant"].includes(m.role) &&
          typeof m.content === "string"
        )
        .slice(-MAX_MESSAGES)
        .map(m => ({
          role: m.role,
          content: m.content.slice(0, 12000),
        }));

      if (!messages.length) {
        return json({ error: "Please enter a message." }, 400);
      }

      const latestUserMessage = [...messages]
        .reverse()
        .find(m => m.role === "user");

      let searchContext = "";

      if (
        latestUserMessage &&
        needsSearch(latestUserMessage.content)
      ) {
        const results = await searchWeb(
          latestUserMessage.content,
          env.TAVILY_API_KEY
        );

        if (results) {
          searchContext =
            "\n\nWeb search information:\n" +
            results +
            "\n\nUse this information where relevant. Be honest if it is insufficient.";
        }
      }

      const systemMessage = {
        role: "system",
        content:
          "You are Shadow Born AI, a helpful, intelligent assistant. " +
          "Answer clearly, accurately and naturally. " +
          "Explain mathematics and science step by step when needed." +
          searchContext,
      };

      const reply = await askGroq(
        [systemMessage, ...messages],
        env
      );

      return json({
        success: true,
        reply,
        message: reply,
      });

    } catch (error) {
      return json({
        success: false,
        error: error.message || "Something went wrong.",
      }, 500);
    }
  },
};
