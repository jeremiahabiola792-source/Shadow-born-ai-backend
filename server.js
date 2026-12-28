
import express from "express";

const app = express();
const PORT = process.env.PORT || 3000;

const GROQ_API_KEY = process.env.GROQ_API_KEY;
const TAVILY_API_KEY = process.env.TAVILY_API_KEY;
const APISH_API_KEY = process.env.APISH_API_KEY;

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const APISH_URL = "https://api.api.sh/flashscore/v1";
const TAVILY_URL = "https://api.tavily.com/search";

const MODELS = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b"
];

const MAX_MESSAGES = 30;
const FOOTBALL_CACHE = new Map();

app.use(express.json({ limit: "1mb" }));

app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});

function cacheGet(key) {
  const item = FOOTBALL_CACHE.get(key);

  if (!item) return null;

  if (Date.now() > item.expires) {
    FOOTBALL_CACHE.delete(key);
    return null;
  }

  return item.value;
}

function cacheSet(key, value, seconds = 60) {
  FOOTBALL_CACHE.set(key, {
    value,
    expires: Date.now() + seconds * 1000
  });
}

async function fetchJSON(url, options = {}, timeout = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal
    });

    const text = await response.text();

    let data;

    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }

    if (!response.ok) {
      const message =
        data?.error?.message ||
        data?.error ||
        data?.message ||
        `Request failed (${response.status})`;

      throw new Error(message);
    }

    return data;
  } finally {
    clearTimeout(timer);
  }
}

/* =========================================
   API.SH FOOTBALL REQUEST
========================================= */

async function footballRequest(endpoint, params = {}, fresh = false) {
  if (!APISH_API_KEY) {
    throw new Error("APISH_API_KEY is missing from Render.");
  }

  const url = new URL(`${APISH_URL}/${endpoint}`);

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }

  if (fresh) {
    url.searchParams.set("fresh", "1");
  }

  return fetchJSON(url.toString(), {
    headers: {
      "x-api-key": APISH_API_KEY
    }
  });
}

/* =========================================
   GENERAL FOOTBALL QUESTION DETECTION
========================================= */

function needsFootball(message) {
  return /\b(football|soccer|match|matches|score|scores|scored|result|results|fixture|fixtures|standings|league table|premier league|champions league|europa league|fa cup|world cup|afcon|kick.?off|goal|goals|live game|live match)\b/i.test(message);
}

function isLiveQuestion(message) {
  return /\b(live|currently|right now|at the moment|ongoing|in progress|playing now|today's live)\b/i.test(message);
}

function isFixtureQuestion(message) {
  return /\b(next match|next game|upcoming|fixtures|when .* play|when is .* playing|upcoming match)\b/i.test(message);
}

/* =========================================
   DATE DETECTION
========================================= */

function getRequestedDateRange(message) {
  const text = message.toLowerCase();
  const now = new Date();

  const yearMatch = text.match(/\b(20\d{2})\b/);

  if (yearMatch) {
    const year = Number(yearMatch[1]);

    return {
      type: "year",
      year,
      start: new Date(Date.UTC(year, 0, 1)),
      end: new Date(Date.UTC(year + 1, 0, 1))
    };
  }

  if (/\blast year\b/.test(text)) {
    const year = now.getUTCFullYear() - 1;

    return {
      type: "year",
      year,
      start: new Date(Date.UTC(year, 0, 1)),
      end: new Date(Date.UTC(year + 1, 0, 1))
    };
  }

  if (/\byesterday\b/.test(text)) {
    const start = new Date(now);
    start.setUTCHours(0, 0, 0, 0);
    start.setUTCDate(start.getUTCDate() - 1);

    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);

    return { type: "day", start, end };
  }

  if (/\blast week\b/.test(text)) {
    const end = new Date(now);
    end.setUTCHours(0, 0, 0, 0);

    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - 7);

    return { type: "week", start, end };
  }

  if (/\btoday\b/.test(text)) {
    const start = new Date(now);
    start.setUTCHours(0, 0, 0, 0);

    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);

    return { type: "day", start, end };
  }

  return null;
}

function matchIsInRange(match, range) {
  if (!range || !match?.start_time) return true;

  const date = new Date(match.start_time);

  if (Number.isNaN(date.getTime())) return false;

  return date >= range.start && date < range.end;
}

/* =========================================
   EXTRACT TEAM NAMES FROM THE QUESTION
========================================= */

function cleanTeamQuery(value) {
  return value
    .replace(/\b(what|was|were|is|are|the|score|scores|result|results|of|for|against|versus|vs|v|football|soccer|team|club|match|game|played|play|playing|yesterday|today|tomorrow|last|week|year|this|season|in|on|at|show|me|tell|give|find|check|please|who|won|between|latest|recent|finished|final|live|current|currently|right|now|their|its|did|do|has|have|how|many|goals|goal|scored|standings|fixture|fixtures|upcoming|next)\b/gi, " ")
    .replace(/\b20\d{2}\b/g, " ")
    .replace(/[?!,.:;()[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTeamQueries(message) {
  const text = message
    .replace(/\b(20\d{2})\b/g, " ")
    .trim();

  const versus = text.match(
    /(.+?)\s+(?:against|versus|vs\.?|v\.?)\s+(.+)/i
  );

  if (versus) {
    const first = cleanTeamQuery(versus[1]);
    const second = cleanTeamQuery(versus[2]);

    return [first, second].filter(Boolean);
  }

  const cleaned = cleanTeamQuery(text);

  return cleaned ? [cleaned] : [];
}

/* =========================================
   DYNAMIC TEAM SEARCH
========================================= */

function normalizeName(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\b(fc|afc|cf|sc|club)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function teamScore(team, query) {
  const name = normalizeName(team.name);
  const wanted = normalizeName(query);

  if (!name || !wanted) return 0;

  if (name === wanted) return 100;

  if (name.startsWith(wanted) || wanted.startsWith(name)) {
    return 85;
  }

  const wantedWords = wanted.split(" ");
  const nameWords = name.split(" ");

  const matching = wantedWords.filter(word =>
    nameWords.includes(word)
  ).length;

  return Math.round((matching / Math.max(wantedWords.length, 1)) * 70);
}

async function findFootballTeam(query) {
  const cacheKey = `team-search:${normalizeName(query)}`;

  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const data = await footballRequest("search", {
    q: query,
    type: "teams",
    sport: "football"
  });

  const results = Array.isArray(data.results)
    ? data.results
    : [];

  const teams = results.filter(item =>
    String(item.type || "").toLowerCase() === "team" &&
    item.id &&
    item.name
  );

  if (!teams.length) return null;

  const ranked = teams
    .map(team => ({
      ...team,
      score: teamScore(team, query)
    }))
    .sort((a, b) => b.score - a.score);

  const best = ranked[0];

  if (!best || best.score < 35) return null;

  // If two results are almost equally good, avoid silently
  // choosing the wrong club.
  const second = ranked[1];

  if (
    second &&
    best.score < 100 &&
    second.score >= best.score - 5 &&
    normalizeName(second.name) !== normalizeName(best.name)
  ) {
    const candidates = ranked.slice(0, 5).map(team => ({
      id: team.id,
      name: team.name,
      country: team.country || "",
      gender: team.gender || ""
    }));

    return {
      ambiguous: true,
      query,
      candidates
    };
  }

  // Prefer the normal senior men's team when it is a clear match.
  const seniorMen = ranked.find(team =>
    team.score >= best.score - 10 &&
    !/\b(u1[0-9]|u2[0-3]|women|ladies|youth|reserves|ii)\b/i.test(team.name) &&
    (!team.gender || /men/i.test(team.gender))
  );

  const selected = seniorMen || best;

  const result = {
    id: selected.id,
    name: selected.name,
    country: selected.country || "",
    gender: selected.gender || "",
    url: selected.url || ""
  };

  cacheSet(cacheKey, result, 3600);

  return result;
}

/* =========================================
   TEAM RESULTS AND FIXTURES
========================================= */

async function getTeamResults(teamId, requestedRange = null) {
  const allMatches = [];
  let page = 0;
  let nextPage = 0;

  // A safety limit prevents endless pagination.
  const MAX_PAGES = 12;

  while (page < MAX_PAGES) {
    const data = await footballRequest("team/results", {
      team_id: teamId,
      sport: "football",
      page
    });

    const matches = Array.isArray(data.matches)
      ? data.matches
      : [];

    if (!matches.length) break;

    allMatches.push(...matches);

    if (requestedRange) {
      const dates = matches
        .map(match => new Date(match.start_time).getTime())
        .filter(Number.isFinite);

      if (dates.length) {
        const oldest = Math.min(...dates);

        if (oldest < requestedRange.start.getTime()) {
          break;
        }
      }
    }

    nextPage = data.next_page;

    if (nextPage === null || nextPage === undefined) {
      break;
    }

    page = Number(nextPage);

    if (!Number.isInteger(page) || page <= 0) break;
  }

  return allMatches;
}

async function getTeamFixtures(teamId) {
  const data = await footballRequest("team/fixtures", {
    team_id: teamId,
    sport: "football"
  });

  return Array.isArray(data.matches) ? data.matches : [];
}

async function getLiveMatches() {
  const data = await footballRequest("live", {
    sport: "football"
  }, true);

  return Array.isArray(data.matches) ? data.matches : [];
}

/* =========================================
   MATCH FORMATTING
========================================= */

function formatMatch(match) {
  const home = match.home_team?.name || "Home team";
  const away = match.away_team?.name || "Away team";

  const homeScore = match.home_score ?? "-";
  const awayScore = match.away_score ?? "-";

  const date = match.start_time
    ? new Date(match.start_time).toUTCString()
    : "Date unavailable";

  const competition =
    match.tournament?.name ||
    match.tournament?.league ||
    "Competition unavailable";

  return [
    `${home} ${homeScore} - ${awayScore} ${away}`,
    `Status: ${match.stage || match.status || "Unknown"}`,
    `Date: ${date}`,
    `Competition: ${competition}`
  ].join("\n");
}

function filterOpponent(matches, opponentQuery) {
  if (!opponentQuery) return matches;

  const wanted = normalizeName(opponentQuery);

  return matches.filter(match => {
    const home = normalizeName(match.home_team?.name);
    const away = normalizeName(match.away_team?.name);

    return (
      home.includes(wanted) ||
      away.includes(wanted) ||
      wanted.includes(home) ||
      wanted.includes(away)
    );
  });
}

/* =========================================
   BUILD FOOTBALL CONTEXT
========================================= */

async function getFootballContext(message) {
  const range = getRequestedDateRange(message);
  const teamQueries = extractTeamQueries(message);

  // A live question without a named team.
  if (isLiveQuestion(message) && !teamQueries.length) {
    const matches = await getLiveMatches();

    return {
      type: "live_matches",
      matches: matches.slice(0, 60)
    };
  }

  if (!teamQueries.length) {
    return {
      type: "no_team_found",
      message: "No team name could be extracted from the question."
    };
  }

  const teams = [];

  for (const query of teamQueries.slice(0, 2)) {
    const team = await findFootballTeam(query);

    if (!team) {
      return {
        type: "team_not_found",
        searched: query,
        message: `API.SH did not find a matching football team for "${query}".`
      };
    }

    if (team.ambiguous) {
      return {
        type: "ambiguous_team",
        searched: query,
        candidates: team.candidates
      };
    }

    teams.push(team);
  }

  // If two teams were requested, search both independently.
  if (teams.length === 2) {
    const [first, second] = teams;

    const firstResults = await getTeamResults(first.id, range);

    const matches = filterOpponent(firstResults, second.name)
      .filter(match => matchIsInRange(match, range));

    return {
      type: "head_to_head_results",
      teams,
      matches: matches.slice(0, 30),
      requestedRange: range
    };
  }

  const team = teams[0];

  if (isLiveQuestion(message)) {
    const live = await getLiveMatches();

    const matches = live.filter(match => {
      const homeId = String(match.home_team?.id || "");
      const awayId = String(match.away_team?.id || "");

      return homeId === String(team.id) ||
        awayId === String(team.id);
    });

    return {
      type: "team_live_matches",
      team,
      matches
    };
  }

  if (isFixtureQuestion(message)) {
    const matches = await getTeamFixtures(team.id);

    return {
      type: "team_fixtures",
      team,
      matches: matches.slice(0, 30)
    };
  }

  const results = await getTeamResults(team.id, range);

  const filtered = results.filter(match =>
    matchIsInRange(match, range)
  );

  return {
    type: "team_results",
    team,
    requestedRange: range,
    matches: filtered.slice(0, 50)
  };
}

/* =========================================
   TAVILY WEB SEARCH
========================================= */

async function searchWeb(query) {
  if (!TAVILY_API_KEY) return "";

  try {
    const data = await fetchJSON(TAVILY_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        api_key: TAVILY_API_KEY,
        query,
        search_depth: "basic",
        max_results: 5,
        include_answer: true
      })
    });

    const results = (data.results || [])
      .map(item =>
        `Title: ${item.title}\nURL: ${item.url}\nContent: ${item.content}`
      )
      .join("\n\n");

    return [
      data.answer || "",
      results
    ].filter(Boolean).join("\n\n");
  } catch (error) {
    console.error("Tavily error:", error.message);
    return "";
  }
}

function needsWebSearch(message) {
  return /\b(search|latest|today|current|currently|news|weather|price|scores|score|find online|2026|2025|2024|2023)\b/i.test(message);
}

/* =========================================
   GROQ AI
========================================= */

const SYSTEM_PROMPT = `
You are Shadow Born AI, an intelligent personal AI assistant.

You are part of Think Fast production.

GENERAL RULES:
- Give clear, accurate and helpful answers.
- Use simple English when appropriate.
- Format answers with Markdown.
- Use headings, bullet points and tables when useful.
- Never invent facts, dates, scores, sources or statistics.
- If information is missing, say so honestly.
- Do not claim that you checked something if no data was provided.

FOOTBALL RULES:
- Use the supplied API.SH football data as the source of match scores and results.
- Do not invent football scores or match dates.
- Distinguish live matches, finished matches and upcoming fixtures.
- When the supplied data has no matching result, clearly say that no matching result was returned.
- When a team search is ambiguous, ask the user to specify the country or team category.
- If a team is not found, do not pretend that it was found.
- For historical questions, use the requested year or date range in the supplied data.
- If only part of a historical season or year was retrieved, do not claim the results are complete.
- Always include the competition and date when available.
- If there are several matches, show the most relevant ones first.
- Do not confuse senior, youth and women's teams.
- Do not use general knowledge to replace missing API scores.

IDENTITY:
If asked who created you, answer:
"Shadow Born AI was created by Shadow Born (Jeremiah Abiola), part of Think Fast production."
Do not claim to be ChatGPT or mention OpenAI as your creator.
`;

/* =========================================
   CHAT COMPLETION
========================================= */

async function askGroq(messages, footballContext = "", webContext = "") {
  if (!GROQ_API_KEY) {
    throw new Error("GROQ_API_KEY is missing from Render.");
  }

  const contextMessage = [
    footballContext
      ? `VERIFIED FOOTBALL DATA:\n${JSON.stringify(footballContext)}`
      : "",
    webContext
      ? `WEB SEARCH RESULTS:\n${webContext}`
      : ""
  ].filter(Boolean).join("\n\n");

  const conversation = [
    {
      role: "system",
      content: SYSTEM_PROMPT
    },
    ...(contextMessage
      ? [{
          role: "system",
          content: contextMessage
        }]
      : []),
    ...messages
  ];

  let lastError;

  for (const model of MODELS) {
    try {
      const data = await fetchJSON(GROQ_URL, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${GROQ_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model,
          messages: conversation,
          temperature: 0.4,
          max_tokens: 1800
        })
      });

      const reply = data.choices?.[0]?.message?.content;

      if (!reply) {
        throw new Error("The AI returned an empty response.");
      }

      return reply;
    } catch (error) {
      lastError = error;
      console.error(`Groq model ${model} failed:`, error.message);
    }
  }

  throw lastError || new Error("All Groq models failed.");
}

/* =========================================
   HEALTH CHECK
========================================= */

app.get("/", (req, res) => {
  res.json({
    status: "online",
    message: "Shadow Born AI backend is running",
    groqConfigured: Boolean(GROQ_API_KEY),
    tavilyConfigured: Boolean(TAVILY_API_KEY),
    footballConfigured: Boolean(APISH_API_KEY)
  });
});

/* =========================================
   FOOTBALL SEARCH ROUTE
========================================= */

app.get("/api/football/search", async (req, res) => {
  try {
    const query = String(req.query.q || req.query.team || "").trim();

    if (!query) {
      return res.status(400).json({
        success: false,
        message: "Enter a team name."
      });
    }

    const data = await footballRequest("search", {
      q: query,
      type: "teams",
      sport: "football"
    });

    res.json({
      success: true,
      query,
      results: data.results || []
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/* =========================================
   FOOTBALL HISTORY ROUTE
========================================= */

app.get("/api/football/history", async (req, res) => {
  try {
    const query = String(req.query.team || "").trim();
    const year = Number(req.query.year);

    if (!query) {
      return res.status(400).json({
        success: false,
        message: "Enter a team name."
      });
    }

    const team = await findFootballTeam(query);

    if (!team) {
      return res.status(404).json({
        success: false,
        message: "Team not found."
      });
    }

    if (team.ambiguous) {
      return res.status(409).json({
        success: false,
        message: "More than one team matched. Specify the country or team category.",
        candidates: team.candidates
      });
    }

    const range = Number.isInteger(year) && year >= 1900 && year <= 2100
      ? {
          start: new Date(Date.UTC(year, 0, 1)),
          end: new Date(Date.UTC(year + 1, 0, 1))
        }
      : null;

    const matches = await getTeamResults(team.id, range);

    res.json({
      success: true,
      team,
      year: range ? year : null,
      matches: matches.filter(match =>
        matchIsInRange(match, range)
      )
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/* =========================================
   FOOTBALL LIVE ROUTE
========================================= */

app.get("/api/football/live", async (req, res) => {
  try {
    const matches = await getLiveMatches();

    res.json({
      success: true,
      matches
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/* =========================================
   FOOTBALL FIXTURES ROUTE
========================================= */

app.get("/api/football/fixtures", async (req, res) => {
  try {
    const query = String(req.query.team || "").trim();

    if (!query) {
      return res.status(400).json({
        success: false,
        message: "Enter a team name."
      });
    }

    const team = await findFootballTeam(query);

    if (!team) {
      return res.status(404).json({
        success: false,
        message: "Team not found."
      });
    }

    if (team.ambiguous) {
      return res.status(409).json({
        success: false,
        candidates: team.candidates
      });
    }

    const matches = await getTeamFixtures(team.id);

    res.json({
      success: true,
      team,
      matches
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/* =========================================
   MAIN CHAT ROUTE
========================================= */

app.post("/api/chat", async (req, res) => {
  try {
    const message = String(
      req.body.message ||
      req.body.messages?.[req.body.messages.length - 1]?.content ||
      ""
    ).trim();

    if (!message) {
      return res.status(400).json({
        success: false,
        reply: "Please enter a message."
      });
    }

    let messages = Array.isArray(req.body.messages)
      ? req.body.messages
      : [];

    messages = messages
      .filter(item =>
        item &&
        ["user", "assistant"].includes(item.role) &&
        typeof item.content === "string"
      )
      .slice(-MAX_MESSAGES)
      .map(item => ({
        role: item.role,
        content: item.content.slice(0, 12000)
      }));

    // Ensure the latest user message is included.
    const lastMessage = messages[messages.length - 1];

    if (
      !lastMessage ||
      lastMessage.role !== "user" ||
      lastMessage.content !== message
    ) {
      messages.push({
        role: "user",
        content: message
      });
    }

    let footballContext = "";
    let webContext = "";

    // Get actual football data before asking the AI.
    if (needsFootball(message)) {
      try {
        footballContext = await getFootballContext(message);
      } catch (error) {
        console.error("Football data error:", error.message);

        footballContext = {
          type: "football_api_error",
          message: error.message,
          instruction: "Do not invent scores. Explain that the football data service could not be reached."
        };
      }
    }

    // Use web search for other current information.
    if (
      !needsFootball(message) &&
      needsWebSearch(message)
    ) {
      webContext = await searchWeb(message);
    }

    const reply = await askGroq(
      messages,
      footballContext,
      webContext
    );

    res.json({
      success: true,
      reply,
      message: reply
    });

  } catch (error) {
    console.error("Chat error:", error);

    res.status(500).json({
      success: false,
      reply: "I encountered a temporary problem connecting to my AI service. Please try again.",
      message: error.message
    });
  }
});

/* =========================================
   START SERVER
========================================= */

app.listen(PORT, () => {
  console.log(`Shadow Born AI backend running on port ${PORT}`);
});
