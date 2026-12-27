
import express from "express";

const app = express();
const PORT = process.env.PORT || 3000;

const MODELS = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b"
];

const MAX_MESSAGES = 30;
const FOOTBALL_API = "https://v3.football.api-sports.io";
const footballCache = new Map();

app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});

app.use(express.json({ limit: "100kb" }));

// DETECT WEB SEARCH QUESTIONS
function needsSearch(message) {
  return /\b(search|latest|today|current|news|weather|price|score|2026|find online)\b/i.test(message);
}

// DETECT TIME QUESTIONS
function needsTime(message) {
  return /\b(time|clock|timezone|time zone|date|today|tomorrow|yesterday|time difference|daylight saving)\b/i.test(message);
}

// DETECT FOOTBALL QUESTIONS
function needsFootball(message) {
  return /\b(football|soccer|premier league|champions league|europa league|la liga|serie a|bundesliga|ligue 1|fa cup|fixtures|fixture|standings|league table|live score|football score|match|matches|kickoff|kick-off|goal|goals|liverpool|arsenal|chelsea|manchester|man city|man united|real madrid|barcelona|bayern|psg|juventus|tottenham)\b/i.test(message);
}

// GROQ AI
async function askGroq(messages, maxTokens = 1200) {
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
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model,
            messages,
            temperature: 0.7,
            max_tokens: maxTokens
          }),
          signal: AbortSignal.timeout(30000)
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

// WORLDWIDE TIME ZONES
async function identifyTimeZones(message) {
  const prompt = [
    {
      role: "system",
      content:
        'Identify IANA time zones for locations mentioned. Return ONLY JSON: {"timeZones":["Europe/London","Asia/Tokyo"]}. ' +
        "Use valid IANA identifiers. Default to Africa/Lagos if no location is specified. " +
        "For ambiguous locations, ask for clarification."
    },
    {
      role: "user",
      content: message
    }
  ];

  const result = await askGroq(prompt, 300);

  try {
    const cleaned = result
      .replace(/```json/gi, "")
      .replace(/```/g, "")
      .trim();

    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");

    if (start === -1 || end === -1) return [];

    const parsed = JSON.parse(
      cleaned.slice(start, end + 1)
    );

    if (!Array.isArray(parsed.timeZones)) return [];

    return [...new Set(
      parsed.timeZones.filter(zone => {
        if (typeof zone !== "string") return false;

        try {
          new Intl.DateTimeFormat("en-US", {
            timeZone: zone
          });
          return true;
        } catch {
          return false;
        }
      })
    )].slice(0, 5);

  } catch {
    return [];
  }
}

function getLocalTime(timeZone) {
  try {
    const now = new Date();

    return {
      timeZone,
      localDateTime: new Intl.DateTimeFormat("en-GB", {
        timeZone,
        dateStyle: "full",
        timeStyle: "long"
      }).format(now),
      utcTimestamp: now.toISOString()
    };
  } catch {
    return null;
  }
}

async function getTimeContext(message) {
  const zones = await identifyTimeZones(message);

  if (!zones.length) {
    return "The requested location could not be identified. Ask the user to specify a city. Never guess the time.";
  }

  const times = zones
    .map(getLocalTime)
    .filter(Boolean);

  return (
    "Verified current worldwide time information:\n" +
    JSON.stringify(times) +
    "\nUse these calculated times. Never invent times."
  );
}

// TAVILY WEB SEARCH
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
        }),
        signal: AbortSignal.timeout(15000)
      }
    );

    if (!response.ok) return null;

    const data = await response.json();

    const results = (data.results || [])
      .map(item =>
        `Title: ${item.title}\nURL: ${item.url}\nInformation: ${(item.content || "").slice(0, 1200)}`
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

// API-FOOTBALL CONNECTION
async function footballRequest(endpoint, params = {}) {
  const apiKey = process.env.API_FOOTBALL_KEY;

  if (!apiKey) {
    throw new Error("API_FOOTBALL_KEY is not configured on Render.");
  }

  const query = new URLSearchParams(params).toString();
  const cacheKey = endpoint + "?" + query;

  const cached = footballCache.get(cacheKey);

  if (cached && Date.now() - cached.time < 30000) {
    return cached.data;
  }

  const response = await fetch(
    `${FOOTBALL_API}${endpoint}?${query}`,
    {
      method: "GET",
      headers: {
        "x-apisports-key": apiKey
      },
      signal: AbortSignal.timeout(15000)
    }
  );

  const data = await response.json();

  if (!response.ok || (data.errors && Object.keys(data.errors).length)) {
    throw new Error(
      JSON.stringify(data.errors || `Football API error ${response.status}`)
    );
  }

  footballCache.set(cacheKey, {
    time: Date.now(),
    data
  });

  return data;
}

// CURRENT DATE IN NIGERIA
function getNigeriaDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

// KEEP ONLY IMPORTANT MATCH INFORMATION
function simplifyFixtures(fixtures) {
  return fixtures.map(item => ({
    id: item.fixture?.id,
    date: item.fixture?.date,
    status: item.fixture?.status?.short,
    elapsed: item.fixture?.status?.elapsed,
    league: item.league?.name,
    country: item.league?.country,
    home: item.teams?.home?.name,
    away: item.teams?.away?.name,
    homeWinner: item.teams?.home?.winner,
    awayWinner: item.teams?.away?.winner,
    homeGoals: item.goals?.home,
    awayGoals: item.goals?.away
  }));
}

// COMPACT FOOTBALL CONTEXT FOR GROQ
async function getFootballContext(message) {
  try {
    let data;
    let description;
    let limit;

    if (/\b(live|currently|right now|playing|live score|score now)\b/i.test(message)) {
      data = await footballRequest("/fixtures", {
        live: "all"
      });

      description = "CURRENT LIVE FOOTBALL FIXTURES";
      limit = 12;

    } else {
      data = await footballRequest("/fixtures", {
        date: getNigeriaDate()
      });

      description = "FOOTBALL FIXTURES FOR TODAY";
      limit = 15;
    }

    if (!data.response || data.response.length === 0) {
      return (
        description +
        ": The API returned no fixtures. Do not invent scores or matches. " +
        "Tell the user that no matching fixtures were returned."
      );
    }

    // Remove unnecessary API data and limit the number of matches.
    const compactMatches = simplifyFixtures(
      data.response.slice(0, limit)
    );

    return (
      description +
      " (verified by API-Football):\n" +
      JSON.stringify(compactMatches) +
      "\nUse these records as the source of truth. " +
      "Status NS means not started, 1H means first half, HT means half-time, 2H means second half, FT means full-time. " +
      "Never invent scores, teams, dates, or match statuses. " +
      "If a requested match is not in the records, say so honestly. " +
      "If more matches exist than those provided, do not claim this is the complete list."
    );

  } catch (error) {
    console.error("Football API error:", error.message);

    return (
      "Football data could not be retrieved. " +
      "Do not invent live scores or fixtures. " +
      "Tell the user the football service is temporarily unavailable."
    );
  }
}

// HEALTH CHECK
app.get("/", (req, res) => {
  res.json({
    status: "online",
    message: "Shadow Born AI backend is running",
    groqConfigured: Boolean(process.env.GROQ_API_KEY),
    tavilyConfigured: Boolean(process.env.TAVILY_API_KEY),
    footballConfigured: Boolean(process.env.API_FOOTBALL_KEY),
    worldwideTime: true
  });
});

// FOOTBALL: LIVE FIXTURES
app.get("/api/football/live", async (req, res) => {
  try {
    const data = await footballRequest("/fixtures", {
      live: "all"
    });

    res.json({
      success: true,
      results: data.results,
      response: data.response
    });

  } catch (error) {
    res.status(503).json({
      success: false,
      error: error.message
    });
  }
});

// FOOTBALL: FIXTURES BY DATE
app.get("/api/football/fixtures", async (req, res) => {
  try {
    const date = req.query.date || getNigeriaDate();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({
        success: false,
        error: "Date must use YYYY-MM-DD format."
      });
    }

    const data = await footballRequest("/fixtures", {
      date
    });

    res.json({
      success: true,
      date,
      results: data.results,
      response: data.response
    });

  } catch (error) {
    res.status(503).json({
      success: false,
      error: error.message
    });
  }
});

// FOOTBALL: MATCH DETAILS
app.get("/api/football/match/:id", async (req, res) => {
  try {
    if (!/^\d+$/.test(req.params.id)) {
      return res.status(400).json({
        success: false,
        error: "Invalid match ID."
      });
    }

    const data = await footballRequest("/fixtures", {
      id: req.params.id
    });

    res.json({
      success: true,
      response: data.response
    });

  } catch (error) {
    res.status(503).json({
      success: false,
      error: error.message
    });
  }
});

// FOOTBALL: LEAGUE STANDINGS
app.get("/api/football/standings", async (req, res) => {
  try {
    const { league, season } = req.query;

    if (!league || !season) {
      return res.status(400).json({
        success: false,
        error: "Provide both league and season."
      });
    }

    const data = await footballRequest("/standings", {
      league,
      season
    });

    res.json({
      success: true,
      response: data.response
    });

  } catch (error) {
    res.status(503).json({
      success: false,
      error: error.message
    });
  }
});

// AI CHAT
app.post("/api/chat", async (req, res) => {
  try {
    const body = req.body || {};

    let messages = Array.isArray(body.messages)
      ? body.messages
      : [];

    if (!messages.length && body.message) {
      messages = [{
        role: "user",
        content: body.message
      }];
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
    let timeContext = "";
    let footballContext = "";

    const isFootballQuestion = latestUserMessage
      ? needsFootball(latestUserMessage.content)
      : false;

    if (latestUserMessage) {
      const question = latestUserMessage.content;

      if (needsTime(question)) {
        timeContext = await getTimeContext(question);
      }

      if (isFootballQuestion) {
        footballContext = await getFootballContext(question);

        // Keep football conversations shorter to protect Groq's token limit.
        messages = messages
          .slice(-8)
          .map(m => ({
            role: m.role,
            content: m.content.slice(0, 1800)
          }));

      } else if (needsSearch(question) && !needsTime(question)) {
        const results = await searchWeb(question);

        if (results) {
          searchContext =
            "\n\nWeb search information:\n" +
            results.slice(0, 7000) +
            "\nUse this information where relevant. Be honest if it is insufficient.";
        }
      }
    }

    const systemMessage = {
      role: "system",
      content:
        "You are Shadow Born AI, an intelligent assistant designed to help with learning, problem-solving, research, creativity, and everyday tasks. " +
        "You are proud to be a Think Fast production. " +
        "If asked who created you, answer: 'I was created by Shadow Born (Jeremiah Abiola), the creator of Shadow Born AI. I am proud to be a Think Fast production.' " +
        "Never claim to be ChatGPT or claim that OpenAI created the Shadow Born AI application. " +
        "If asked who created your creator, answer: 'It is the almighty God that created my creator, and it is God that created everybody.' " +
        "Answer clearly, accurately and naturally. " +
        "Explain mathematics and science step by step when needed. " +
        "Whenever a user requests a website, source, or link, provide the actual URL when available. " +
        "Format clickable links using Markdown. Never invent website URLs. " +
        "\n\n" + timeContext +
        "\n\n" + footballContext +
        "\n\n" + searchContext
    };

    const reply = await askGroq(
      [systemMessage, ...messages],
      isFootballQuestion ? 1000 : 1200
    );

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

// INVALID JSON AND OVERSIZED REQUESTS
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
