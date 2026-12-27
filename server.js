
import express from "express";

const app = express();
const PORT = process.env.PORT || 3000;

/* =====================================
   CONFIGURATION
===================================== */

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const TAVILY_URL = "https://api.tavily.com/search";
const APISH_URL = "https://api.api.sh";

const MODELS = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b"
];

const MAX_MESSAGES = 30;
const MAX_MESSAGE_LENGTH = 12000;

app.use(express.json({ limit: "1mb" }));

app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.header(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization"
  );

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});

/* =====================================
   CACHE
===================================== */

const cache = new Map();

function getCache(key) {
  const item = cache.get(key);

  if (!item) return null;

  if (Date.now() > item.expires) {
    cache.delete(key);
    return null;
  }

  return item.data;
}

function setCache(key, data, duration = 30000) {
  cache.set(key, {
    data,
    expires: Date.now() + duration
  });
}

/* =====================================
   FETCH HELPER
===================================== */

async function fetchJSON(url, options = {}, timeout = 20000) {
  const controller = new AbortController();

  const timer = setTimeout(() => {
    controller.abort();
  }, timeout);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal
    });

    const text = await response.text();

    let data;

    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }

    if (!response.ok) {
      throw new Error(
        data.error ||
        data.message ||
        `Request failed: ${response.status}`
      );
    }

    return data;
  } finally {
    clearTimeout(timer);
  }
}

/* =====================================
   API.SH FOOTBALL SERVICE
===================================== */

async function apiShGet(endpoint, params = {}, cacheTime = 20000) {
  if (!process.env.APISH_API_KEY) {
    throw new Error("APISH_API_KEY is not configured in Render.");
  }

  const url = new URL(
    `${APISH_URL}/flashscore/v1/${endpoint}`
  );

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }

  const cacheKey = url.toString();

  if (params.fresh !== "1") {
    const cached = getCache(cacheKey);
    if (cached) return cached;
  }

  const data = await fetchJSON(
    url.toString(),
    {
      headers: {
        "x-api-key": process.env.APISH_API_KEY
      }
    },
    25000
  );

  if (params.fresh !== "1") {
    setCache(cacheKey, data, cacheTime);
  }

  return data;
}

/* =====================================
   FOOTBALL DATA SIMPLIFICATION
===================================== */

function simplifyFixtures(data) {
  const matches = Array.isArray(data.matches)
    ? data.matches
    : [];

  return matches.slice(0, 20).map(match => ({
    id: match.id,
    date: match.start_time,
    status: match.status,
    stage: match.stage,

    league:
      match.tournament?.name ||
      match.tournament?.league ||
      "Unknown competition",

    country: match.tournament?.country || "",

    home: match.home_team?.name || "Home team",
    away: match.away_team?.name || "Away team",

    homeScore: match.home_score,
    awayScore: match.away_score,

    winner: match.winner || null
  }));
}

/* =====================================
   FOOTBALL API ROUTES
===================================== */

// Live matches
app.get("/api/football/live", async (req, res) => {
  try {
    const data = await apiShGet(
      "live",
      {
        sport: "football",
        fresh: req.query.fresh === "1" ? "1" : undefined
      },
      15000
    );

    res.json({
      success: true,
      source: "API.SH",
      ...data
    });

  } catch (error) {
    console.error("Live football error:", error.message);

    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Fixtures and results by date
app.get("/api/football/fixtures", async (req, res) => {
  try {
    const date = req.query.date;

    if (
      date &&
      !/^\d{4}-\d{2}-\d{2}$/.test(date)
    ) {
      return res.status(400).json({
        success: false,
        error: "Date must use YYYY-MM-DD format."
      });
    }

    const data = await apiShGet(
      "matches",
      {
        sport: "football",
        date: date || undefined,
        day: date ? undefined : (req.query.day ?? 0),
        status: req.query.status,
        country: req.query.country
      },
      60000
    );

    res.json({
      success: true,
      source: "API.SH",
      ...data
    });

  } catch (error) {
    console.error("Fixtures error:", error.message);

    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Match details
app.get("/api/football/match/:id", async (req, res) => {
  try {
    const data = await apiShGet(
      "match",
      {
        match_id: req.params.id
      },
      30000
    );

    res.json({
      success: true,
      source: "API.SH",
      ...data
    });

  } catch (error) {
    console.error("Match details error:", error.message);

    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Search teams and competitions
app.get("/api/football/search", async (req, res) => {
  try {
    const query = req.query.q;

    if (!query) {
      return res.status(400).json({
        success: false,
        error: "Enter a team or competition name."
      });
    }

    const data = await apiShGet(
      "search",
      {
        q: query,
        sport: "football"
      },
      300000
    );

    res.json({
      success: true,
      source: "API.SH",
      ...data
    });

  } catch (error) {
    console.error("Football search error:", error.message);

    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// League standings
app.get("/api/football/standings", async (req, res) => {
  try {
    const { tournament_id, stage_id } = req.query;

    if (!tournament_id || !stage_id) {
      return res.status(400).json({
        success: false,
        error: "tournament_id and stage_id are required."
      });
    }

    const data = await apiShGet(
      "standings",
      {
        tournament_id,
        stage_id
      },
      300000
    );

    res.json({
      success: true,
      source: "API.SH",
      ...data
    });

  } catch (error) {
    console.error("Standings error:", error.message);

    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/* =====================================
   DETECT FOOTBALL QUESTIONS
===================================== */

function needsFootball(message) {
  return /\b(football|soccer|premier league|champions league|europa league|conference league|la liga|serie a|bundesliga|ligue 1|world cup|afcon|live score|football score|fixtures|standings|league table|match result|kickoff|kick off|match today|matches today|goal|goals|arsenal|chelsea|liverpool|manchester united|manchester city|real madrid|barcelona|bayern munich|tottenham|newcastle|psg|juventus|inter milan|ac milan)\b/i.test(message);
}

function needsLiveFootball(message) {
  return /\b(live|currently|right now|happening now|playing now|live score|current score|in progress)\b/i.test(message);
}

/* =====================================
   FOOTBALL CONTEXT FOR AI
===================================== */

async function getFootballContext(message) {
  try {
    let data;

    if (needsLiveFootball(message)) {
      data = await apiShGet(
        "live",
        { sport: "football" },
        15000
      );
    } else {
      data = await apiShGet(
        "matches",
        { sport: "football", day: 0 },
        60000
      );
    }

    const matches = simplifyFixtures(data);

    if (!matches.length) {
      return "API.SH returned no matches for this request.";
    }

    return JSON.stringify({
      source: "API.SH Flashscore data",
      type: needsLiveFootball(message)
        ? "Live matches"
        : "Today's matches",
      count: matches.length,
      matches: matches
    });

  } catch (error) {
    console.error("Football context error:", error.message);

    return `Football data could not be retrieved: ${error.message}`;
  }
}

/* =====================================
   TAVILY WEB SEARCH
===================================== */

function needsSearch(message) {
  return /\b(search|latest|today|current|currently|news|weather|price|score|2026|2027|find online|look up|recent|this week|breaking|who won|what happened)\b/i.test(message);
}

async function searchWeb(query) {
  if (!process.env.TAVILY_API_KEY) {
    return "Web search is not configured.";
  }

  try {
    const data = await fetchJSON(
      TAVILY_URL,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          api_key: process.env.TAVILY_API_KEY,
          query,
          search_depth: "basic",
          max_results: 5,
          include_answer: true
        })
      },
      20000
    );

    const results = (data.results || [])
      .slice(0, 5)
      .map(item => ({
        title: item.title,
        url: item.url,
        content: (item.content || "").slice(0, 1200)
      }));

    return JSON.stringify({
      answer: data.answer || "",
      results
    });

  } catch (error) {
    console.error("Tavily error:", error.message);

    return "Web search is temporarily unavailable.";
  }
}

/* =====================================
   WORLDWIDE TIME SUPPORT
===================================== */

function needsTime(message) {
  return /\b(time in|current time|local time|what time is it|time now|timezone|time zone)\b/i.test(message);
}

async function resolveTimezone(place) {
  const prompt = `
Identify the IANA timezone for this location: ${place}

Return ONLY valid JSON:
{"timezone":"Africa/Lagos"}

Use the closest correct IANA timezone.
If the location cannot be identified, return:
{"timezone":"UTC"}
`;

  try {
    const data = await fetchJSON(
      GROQ_URL,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: "openai/gpt-oss-20b",
          messages: [
            { role: "user", content: prompt }
          ],
          temperature: 0,
          max_tokens: 100
        })
      },
      12000
    );

    const content = data.choices?.[0]?.message?.content || "";
    const match = content.match(/\{[\s\S]*\}/);

    if (!match) return "UTC";

    const parsed = JSON.parse(match[0]);
    const timezone = parsed.timezone;

    new Intl.DateTimeFormat("en-US", {
      timeZone: timezone
    });

    return timezone;

  } catch {
    return "UTC";
  }
}

async function getWorldwideTimeContext(message) {
  const place = message
    .replace(/what time is it|what is the time|current time|local time|time now|time in|timezone|time zone/gi, "")
    .replace(/[?.,!]/g, "")
    .trim();

  if (!place) {
    return `Current UTC time: ${new Date().toISOString()}`;
  }

  const timezone = await resolveTimezone(place);

  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    dateStyle: "full",
    timeStyle: "long"
  }).format(new Date());

  return `Location: ${place}. Timezone: ${timezone}. Current local date and time: ${time}.`;
}

/* =====================================
   GROQ AI
===================================== */


const SYSTEM_PROMPT = `
You are Shadow Born AI, an intelligent personal AI assistant.

You are part of Think Fast production.

CREATOR IDENTITY:
If asked who created you, who made you, or who is your developer,
your answer must include:
"Shadow Born (Jeremiah Abiola)"
and
"Think Fast production".

GENERAL BEHAVIOUR:
- Be helpful, intelligent, accurate and conversational.
- Give direct and natural answers.
- Explain complicated topics in simple steps.
- Do not invent facts, sources, scores or events.
- Never expose API keys or internal server configuration.
- Never mention ChatGPT or OpenAI as your creator.

TABLE FORMATTING RULES:
- Whenever information is best presented in rows and columns, use a Markdown table.
- Use tables for football scores, fixtures, league standings, comparisons, statistics, prices, budgets, schedules, academic results and similar structured information.
- Use clear and meaningful column headings.
- Keep tables organised and easy to read.
- Do not write table data using plain paragraphs or pipe-separated text outside a Markdown table.
- Do not use a table when a normal explanation, short answer or bullet list is more suitable.
- Introduce tables with a short natural sentence when appropriate.
- Do not repeat the entire table in paragraphs afterwards.

FOOTBALL RULES:
- Use supplied football data when answering football questions.
- Present live matches in a proper Markdown table.
- Include competition, home team, away team, score, match minute and status whenever available.
- Distinguish LIVE, HALF-TIME, FINISHED and UPCOMING matches.
- Never invent missing match minutes or scores.
- Answer naturally like a knowledgeable football assistant.
- Never mention API.SH, Flashscore API, APIs, backend services or data providers.
- Never say "the data source returned" or "the API returned".
- If live football information is unavailable, explain that briefly without inventing results.
- When asked about a particular club, focus on that club's matches.

WEB SEARCH:
- Do not claim to have searched the web unless search results are supplied.
- Use supplied search results accurately.

TIME:
- Use supplied current date and time information when relevant.
- Give the correct local time for the requested location.

RESPONSE STYLE:
- Use headings when they improve organisation.
- Use bullet points for short lists.
- Use Markdown tables for structured comparisons and data.
- Use readable Markdown formatting.
- Avoid unnecessary introductions and repetitive conclusions.
`;


async function askGroq(messages, maxTokens = 1200) {
  let lastError;

  for (const model of MODELS) {
    try {
      const data = await fetchJSON(
        GROQ_URL,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model,
            messages,
            temperature: 0.6,
            max_tokens: maxTokens
          })
        },
        45000
      );

      const reply = data.choices?.[0]?.message?.content;

      if (!reply) {
        throw new Error("The AI returned an empty response.");
      }

      return reply;

    } catch (error) {
      lastError = error;
      console.error(`Groq model ${model} error:`, error.message);
    }
  }

  throw lastError || new Error("All Groq models failed.");
}

/* =====================================
   CHAT ENDPOINT
===================================== */

app.post("/api/chat", async (req, res) => {
  try {
    if (!process.env.GROQ_API_KEY) {
      return res.status(500).json({
        success: false,
        error: "GROQ_API_KEY is not configured."
      });
    }

    const message = String(req.body.message || "").trim();

    if (!message) {
      return res.status(400).json({
        success: false,
        error: "Please enter a message."
      });
    }

    if (message.length > MAX_MESSAGE_LENGTH) {
      return res.status(400).json({
        success: false,
        error: "Your message is too long."
      });
    }

    const history = Array.isArray(req.body.messages)
      ? req.body.messages
      : [];

    const isFootball = needsFootball(message);
    const isTimeQuestion = needsTime(message);
    const isSearchQuestion = needsSearch(message);

    // Keep history small to reduce Groq token usage.
    const recentHistory = history
      .filter(item =>
        ["user", "assistant"].includes(item.role) &&
        typeof item.content === "string"
      )
      .slice(-(isFootball ? 8 : MAX_MESSAGES))
      .map(item => ({
        role: item.role,
        content: item.content.slice(
          0,
          isFootball ? 1800 : MAX_MESSAGE_LENGTH
        )
      }));

    const contextParts = [];

    // Football data
    if (isFootball) {
      const footballData = await getFootballContext(message);

      contextParts.push(
        `FOOTBALL DATA:\n${footballData}`
      );
    }

    // Web search
    if (isSearchQuestion && !isFootball) {
      const searchData = await searchWeb(message);

      contextParts.push(
        `WEB SEARCH RESULTS:\n${searchData}`
      );
    }

    // Worldwide time
    if (isTimeQuestion) {
      const timeData = await getWorldwideTimeContext(message);

      contextParts.push(
        `WORLDWIDE TIME INFORMATION:\n${timeData}`
      );
    }

    const finalMessages = [
      {
        role: "system",
        content: SYSTEM_PROMPT
      },
      ...recentHistory
    ];

    if (contextParts.length) {
      finalMessages.push({
        role: "system",
        content: contextParts.join("\n\n")
      });
    }

    finalMessages.push({
      role: "user",
      content: message
    });

    const reply = await askGroq(
      finalMessages,
      isFootball ? 1000 : 1200
    );

    res.json({
      success: true,
      reply,
      message: reply
    });

  } catch (error) {
    console.error("Chat error:", error.message);

    res.status(500).json({
      success: false,
      error: "Shadow Born AI could not complete your request. Please try again."
    });
  }
});

/* =====================================
   HEALTH CHECK
===================================== */

app.get("/", (req, res) => {
  res.json({
    status: "online",
    message: "Shadow Born AI backend is running",

    groqConfigured: Boolean(process.env.GROQ_API_KEY),
    tavilyConfigured: Boolean(process.env.TAVILY_API_KEY),
    apishConfigured: Boolean(process.env.APISH_API_KEY),

    footballProvider: "API.SH Flashscore",
    worldwideTime: true,

    endpoints: {
      chat: "/api/chat",
      liveFootball: "/api/football/live",
      fixtures: "/api/football/fixtures",
      match: "/api/football/match/:id",
      searchFootball: "/api/football/search",
      standings: "/api/football/standings"
    }
  });
});

/* =====================================
   ERROR HANDLER
===================================== */

app.use((err, req, res, next) => {
  console.error("Server error:", err.message);

  res.status(500).json({
    success: false,
    error: "An internal server error occurred."
  });
});

/* =====================================
   START SERVER
===================================== */

app.listen(PORT, () => {
  console.log("================================");
  console.log("SHADOW BORN AI BACKEND");
  console.log("================================");
  console.log(`Server running on port ${PORT}`);
  console.log("Groq:", Boolean(process.env.GROQ_API_KEY));
  console.log("Tavily:", Boolean(process.env.TAVILY_API_KEY));
  console.log("API.SH:", Boolean(process.env.APISH_API_KEY));
  console.log("Football provider: API.SH");
  console.log("Worldwide time: Enabled");
  console.log("================================");
});
