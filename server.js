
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
const footballCache = new Map();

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

/* =====================================
   CACHE
===================================== */

function cacheGet(key) {
  const item = footballCache.get(key);

  if (!item) return null;

  if (Date.now() > item.expires) {
    footballCache.delete(key);
    return null;
  }

  return item.value;
}

function cacheSet(key, value, seconds = 60) {
  footballCache.set(key, {
    value,
    expires: Date.now() + seconds * 1000
  });
}

/* =====================================
   FETCH HELPER
===================================== */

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

/* =====================================
   API.SH REQUEST
===================================== */

async function footballRequest(endpoint, params = {}) {
  if (!APISH_API_KEY) {
    throw new Error("APISH_API_KEY is missing from Render.");
  }

  const url = new URL(`${APISH_URL}/${endpoint}`);

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }

  return fetchJSON(url.toString(), {
    headers: {
      "x-api-key": APISH_API_KEY
    }
  });
}

/* =====================================
   FOOTBALL QUESTION DETECTION
===================================== */

function needsFootball(message) {
  return /\b(football|soccer|match|matches|score|scores|scored|result|results|fixture|fixtures|standings|league table|premier league|champions league|europa league|fa cup|world cup|afcon|goal|goals|live game|live match)\b/i.test(message);
}

function isLiveQuestion(message) {
  return /\b(live|currently|right now|at the moment|ongoing|in progress|playing now)\b/i.test(message);
}

function isFixtureQuestion(message) {
  return /\b(next match|next game|upcoming|fixtures|when .* play|when is .* playing)\b/i.test(message);
}

/* =====================================
   DATE DETECTION
===================================== */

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

/* =====================================
   TEAM NAME EXTRACTION
===================================== */

function cleanTeamQuery(value) {
  return String(value || "")
    .replace(/\b(what|was|were|is|are|the|score|scores|result|results|of|for|against|versus|vs|football|soccer|team|club|match|matches|game|played|play|playing|yesterday|today|tomorrow|last|week|year|this|season|in|on|at|show|me|tell|give|find|check|please|who|won|between|latest|recent|finished|final|live|current|currently|right|now|their|its|did|do|has|have|how|many|goals|goal|scored|standings|fixture|fixtures|upcoming|next)\b/gi, " ")
    .replace(/\b20\d{2}\b/g, " ")
    .replace(/[?!,.:;()[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTeamQueries(message) {
  let text = String(message || "").trim();

  // Remove common question beginnings.
  text = text.replace(
    /^(?:please\s+)?(?:can you\s+)?(?:tell me\s+)?(?:what was|what is|what's|show me|check|find|give me)\s+/i,
    ""
  );

  // Remove common score/result phrases.
  text = text.replace(
    /^(?:the\s+)?(?:score|result|results|fixtures|matches)\s+(?:of|for)\s+/i,
    ""
  );

  // Remove common question endings.
  text = text.replace(
    /\s+(?:score|result|results|match|matches|game|goals|today|yesterday|tomorrow|last week|last year|this year|in 20\d{2})\s*[?!.,]*$/i,
    ""
  );

  // Separate two teams in a head-to-head question.
  const versus = text.match(
    /(.+?)\s+(?:against|versus|vs\.?|v\.?)\s+(.+)/i
  );

  if (versus) {
    return [
      cleanTeamQuery(versus[1]),
      cleanTeamQuery(versus[2])
    ].filter(Boolean);
  }

  const cleaned = cleanTeamQuery(text);

  return cleaned ? [cleaned] : [];
}

/* =====================================
   TEAM NAME NORMALIZATION
===================================== */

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

  return Math.round(
    matching / Math.max(wantedWords.length, 1) * 70
  );
}

/* =====================================
   DYNAMIC TEAM SEARCH
===================================== */

function getSearchVariants(query) {
  const original = String(query || "").trim();

  const variants = [original];

  // Retry if an unwanted leading word was accidentally included.
  const withoutLeadingWord = original.replace(
    /^(?:os|of|the|team)\s+/i,
    ""
  ).trim();

  if (
    withoutLeadingWord &&
    withoutLeadingWord.toLowerCase() !== original.toLowerCase()
  ) {
    variants.push(withoutLeadingWord);
  }

  return [...new Set(variants)];
}

async function findFootballTeam(query) {
  const cacheKey = `team:${normalizeName(query)}`;

  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  for (const searchQuery of getSearchVariants(query)) {
    const data = await footballRequest("search", {
      q: searchQuery,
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

    if (!teams.length) continue;

    const ranked = teams
      .map(team => ({
        ...team,
        score: teamScore(team, searchQuery)
      }))
      .sort((a, b) => b.score - a.score);

    const best = ranked[0];

    if (!best || best.score < 35) continue;

    const second = ranked[1];

    if (
      second &&
      best.score < 100 &&
      second.score >= best.score - 5 &&
      normalizeName(second.name) !== normalizeName(best.name)
    ) {
      return {
        ambiguous: true,
        query: searchQuery,
        candidates: ranked.slice(0, 5).map(team => ({
          id: team.id,
          name: team.name,
          country: team.country || "",
          gender: team.gender || ""
        }))
      };
    }

    const seniorTeam = ranked.find(team =>
      team.score >= best.score - 10 &&
      !/\b(u1[0-9]|u2[0-3]|women|ladies|youth|reserves|ii)\b/i.test(team.name) &&
      (!team.gender || /men/i.test(team.gender))
    );

    const selected = seniorTeam || best;

    const result = {
      id: selected.id,
      name: selected.name,
      country: selected.country || "",
      gender: selected.gender || ""
    };

    cacheSet(cacheKey, result, 3600);

    return result;
  }

  return null;
}

/* =====================================
   TEAM RESULTS
===================================== */

async function getTeamResults(teamId, requestedRange = null) {
  const allMatches = [];
  let page = 0;

  const MAX_PAGES = 12;

  for (let count = 0; count < MAX_PAGES; count++) {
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

      if (
        dates.length &&
        Math.min(...dates) < requestedRange.start.getTime()
      ) {
        break;
      }
    }

    const nextPage = data.next_page;

    if (nextPage === null || nextPage === undefined) {
      break;
    }

    page = Number(nextPage);

    if (!Number.isInteger(page) || page <= 0) {
      break;
    }
  }

  return allMatches;
}

/* =====================================
   TEAM FIXTURES
===================================== */

async function getTeamFixtures(teamId) {
  const data = await footballRequest("team/fixtures", {
    team_id: teamId,
    sport: "football"
  });

  return Array.isArray(data.matches)
    ? data.matches
    : [];
}

/* =====================================
   LIVE MATCHES
===================================== */

async function getLiveMatches() {
  const data = await footballRequest("live", {
    sport: "football"
  });

  return Array.isArray(data.matches)
    ? data.matches
    : [];
}

/* =====================================
   MATCH FILTERING
===================================== */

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

/* =====================================
   FOOTBALL CONTEXT
===================================== */

async function getFootballContext(message) {
  const range = getRequestedDateRange(message);
  const teamQueries = extractTeamQueries(message);

  if (!teamQueries.length) {
    if (isLiveQuestion(message)) {
      return {
        type: "live_matches",
        matches: await getLiveMatches()
      };
    }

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
        message: `No matching team was returned for "${query}".`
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

  // Two teams: find their matches against each other.
  if (teams.length === 2) {
    const [first, second] = teams;

    const results = await getTeamResults(first.id, range);

    const matches = filterOpponent(results, second.name)
      .filter(match => matchIsInRange(match, range));

    return {
      type: "head_to_head_results",
      teams,
      matches: matches.slice(0, 30),
      requestedRange: range
    };
  }

  const team = teams[0];

  // Team live scores.
  if (isLiveQuestion(message)) {
    const live = await getLiveMatches();

    const matches = live.filter(match => {
      const homeId = String(match.home_team?.id || "");
      const awayId = String(match.away_team?.id || "");

      return (
        homeId === String(team.id) ||
        awayId === String(team.id)
      );
    });

    return {
      type: "team_live_matches",
      team,
      matches
    };
  }

  // Upcoming matches.
  if (isFixtureQuestion(message)) {
    const matches = await getTeamFixtures(team.id);

    return {
      type: "team_fixtures",
      team,
      matches: matches.slice(0, 30)
    };
  }

  // Historical and recent results.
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

/* =====================================
   WEB SEARCH
===================================== */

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
  return /\b(search|latest|today|current|currently|news|weather|price|find online|2026|2025|2024|2023)\b/i.test(message);
}

/* =====================================
   AI SYSTEM PROMPT
===================================== */

const SYSTEM_PROMPT = `
You are Shadow Born AI, an intelligent personal AI assistant.

You are part of Think Fast production.

GENERAL RULES:
- Give accurate and helpful answers.
- Use clear, simple English.
- Format answers with Markdown.
- Use headings, bullet points and tables when useful.
- Never invent facts, scores, dates or statistics.
- If information is missing, say so honestly.

FOOTBALL RULES:
- Use supplied API.SH data for football scores and results.
- Never invent football scores.
- Distinguish live matches, finished matches and upcoming fixtures.
- If no matching result is supplied, say that no matching result was returned.
- If a team search is ambiguous, ask for its country or team category.
- Do not pretend a team was found if the API did not return it.
- Use the requested date or year when filtering results.
- Do not claim historical results are complete if only some pages were retrieved.
- Include match dates and competitions when available.
- Do not confuse senior, youth and women's teams.
- If the football service fails, explain that the data service could not be reached.

IDENTITY:
If asked who created you, answer:
"Shadow Born AI was created by Shadow Born (Jeremiah Abiola), part of Think Fast production."

Do not claim to be ChatGPT or mention OpenAI as your creator.
`;

/* =====================================
   GROQ AI REQUEST
===================================== */

async function askGroq(messages, footballContext = "", webContext = "") {
  if (!GROQ_API_KEY) {
    throw new Error("GROQ_API_KEY is missing from Render.");
  }

  const contextMessage = [
    footballContext
      ? `FOOTBALL DATA:\n${JSON.stringify(footballContext)}`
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

/* =====================================
   HEALTH CHECK
===================================== */

app.get("/", (req, res) => {
  res.json({
    status: "online",
    message: "Shadow Born AI backend is running",
    groqConfigured: Boolean(GROQ_API_KEY),
    tavilyConfigured: Boolean(TAVILY_API_KEY),
    footballConfigured: Boolean(APISH_API_KEY)
  });
});

/* =====================================
   FOOTBALL SEARCH API
===================================== */

app.get("/api/football/search", async (req, res) => {
  try {
    const query = String(
      req.query.q || req.query.team || ""
    ).trim();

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
        message: "No matching team was found."
      });
    }

    res.json({
      success: true,
      team
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/* =====================================
   FOOTBALL HISTORY API
===================================== */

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
        message: "More than one team matched.",
        candidates: team.candidates
      });
    }

    const range =
      Number.isInteger(year) && year >= 1900 && year <= 2100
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

/* =====================================
   LIVE FOOTBALL API
===================================== */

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

/* =====================================
   FOOTBALL FIXTURES API
===================================== */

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

/* =====================================
   MAIN CHAT API
===================================== */

app.post("/api/chat", async (req, res) => {
  try {
    const incomingMessages = Array.isArray(req.body.messages)
      ? req.body.messages
      : [];

    const message = String(
      req.body.message ||
      incomingMessages[incomingMessages.length - 1]?.content ||
      ""
    ).trim();

    if (!message) {
      return res.status(400).json({
        success: false,
        reply: "Please enter a message."
      });
    }

    let messages = incomingMessages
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

    if (needsFootball(message)) {
      try {
        footballContext = await getFootballContext(message);
      } catch (error) {
        console.error("Football error:", error.message);

        footballContext = {
          type: "football_api_error",
          message: error.message,
          instruction: "Do not invent scores. Explain that the football data service could not be reached."
        };
      }
    }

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

/* =====================================
   START SERVER
===================================== */

app.listen(PORT, () => {
  console.log(
    `Shadow Born AI backend running on port ${PORT}`
  );
});
