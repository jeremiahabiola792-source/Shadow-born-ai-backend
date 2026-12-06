
import express from "express";

const app = express();

const PORT = process.env.PORT || 3000;

const MODELS = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b"
];

const MAX_MESSAGES = 30;

app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header(
    "Access-Control-Allow-Methods",
    "GET, POST, OPTIONS"
  );
  res.header(
    "Access-Control-Allow-Headers",
    "Content-Type"
  );

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});

app.use(express.json({ limit: "100kb" }));

function needsSearch(message) {
  return /\b(search|latest|today|current|news|weather|price|score|2026|find online)\b/i.test(message);
}


async function searchWeb(query) {
  const apiKey = process.env.TAVILY_API_KEY;

  if (!apiKey) return null;

  try {
    const response = await fetch(
      "https://api.tavily.com/search",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          api_key: apiKey,
          query,
          search_depth: "basic",
          max_results: 5,
          include_answer: true
        })
      }
    );

    if (!response.ok) return null;

    const data = await response.json();

    const results = (data.results || [])
      .map(item =>
        `Title: ${item.title}\nURL: ${item.url}\nInformation: ${item.content}`
      )
      .join("\n\n");

    return (
      (data.answer || "") +
      "\n\nSearch results:\n" +
      results
    );

  } catch {
    return null;
  }
}


async function askGroq(messages) {
  const apiKey = process.env.GROQ_API_KEY;

  if (!apiKey) {
    throw new Error("Groq API key is not configured.");
  }

  let lastError = "AI service unavailable";

  for (const model of MODELS) {
    try {
      const response = await fetch(
        "https://api.groq.com/openai/v1/chat/completions",
        {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${apiKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model,
            messages,
            temperature: 0.7,
            max_tokens: 2048
          })
        }
      );

      const data = await response.json();

      if (!response.ok) {
        lastError =
          data.error?.message ||
          `Groq error ${response.status}`;

        continue;
      }

      return data.choices?.[0]?.message?.content ||
        "No response received.";

    } catch (error) {
      lastError = error.message;
    }
  }

  throw new Error(lastError);
}

// Backend health check
app.get("/", (req, res) => {
  res.json({
    status: "online",
    message: "Shadow Born AI backend is running",
    groqConfigured: Boolean(process.env.GROQ_API_KEY),
    tavilyConfigured: Boolean(process.env.TAVILY_API_KEY)
  });
});

// AI chat endpoint

function getWorldTimes() {
  const zones = Intl.supportedValuesOf("timeZone");

  return zones.map(zone => {
    const time = new Date().toLocaleString("en-US", {
      timeZone: zone,
      dateStyle: "full",
      timeStyle: "long"
    });

    return `${zone}: ${time}`;
  }).join("\n");
}

app.post("/api/chat", async (req, res) => {
  try {
    const body = req.body || {};

    let messages = Array.isArray(body.messages)
      ? body.messages
      : [];

    if (!messages.length && body.message) {
      messages = [
        {
          role: "user",
          content: body.message
        }
      ];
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
        content: m.content.slice(0, 12000)
      }));

    if (!messages.length) {
      return res.status(400).json({
        error: "Please enter a message."
      });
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
        latestUserMessage.content
      );

      if (results) {
        searchContext =
          "\n\nWeb search information:\n" +
          results +
          "\n\nUse this information where relevant. Be honest if it is insufficient.";
      }
    }
    
const worldTimeInformation = getWorldTimes();
    const systemMessage = {
      role: "system",
      content:
        "You are Shadow Born AI, an intelligent assistant designed to help with learning, problem-solving, research, creativity, and everyday tasks. " +
        "You are proud to be a Think Fast production. " +
        "If asked who created you, answer: 'I was created by Shadow Born (Jeremiah Abiola), the creator of Shadow Born AI. I am proud to be a Think Fast production.' " +
        "Never claim to be ChatGPT or claim that OpenAI created the Shadow Born AI application. " +
        "Answer clearly, accurately and naturally. " +
        "Explain mathematics and science step by step when needed." +
        "If asked who created ur creator say it is God. " +
        "Whenever a user requests a website, source, or link, provide the actual URL when available. Format clickable links using Markdown: [Website name](https://example.com). Never invent website URLs. " +
        "Use the following live world time information to answer questions about dates and times in any country or time zone. " +
"Identify the correct time zone for the location requested. " +
"Never guess or invent the current time. " +
"World time information:\n" + worldTimeInformation + " " +
        searchContext
    };

    const reply = await askGroq([
      systemMessage,
      ...messages
    ]);

    return res.json({
      success: true,
      reply,
      message: reply
    });

  } catch (error) {
    console.error("Chat error:", error.message);

    return res.status(500).json({
      success: false,
      error: error.message || "Something went wrong."
    });
  }
});

// Handle invalid JSON
app.use((error, req, res, next) => {
  if (error instanceof SyntaxError && error.status === 400) {
    return res.status(400).json({
      error: "Invalid JSON request."
    });
  }

  if (error.status === 413) {
    return res.status(413).json({
      error: "Request is too large."
    });
  }

  next(error);
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Shadow Born AI running on port ${PORT}`);
});
