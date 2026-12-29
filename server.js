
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
const sportsCache = new Map();

app.use(express.json({ limit: "1mb" }));

app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

/* =====================================
   SUPPORTED SPORTS
===================================== */

const SPORTS = {
  football: ["football", "soccer"],
  tennis: ["tennis"],
  basketball: ["basketball"],
  hockey: ["hockey", "ice hockey"],
  "american-football": ["american football", "nfl"],
  baseball: ["baseball", "mlb"],
  handball: ["handball"],
  rugby: ["rugby"],
  floorball: ["floorball"],
  bandy: ["bandy"],
  futsal: ["futsal"],
  volleyball: ["volleyball"],
  cricket: ["cricket"],
  darts: ["darts"],
  snooker: ["snooker"],
  boxing: ["boxing"],
  "beach-volleyball": ["beach volleyball"],
  "aussie-rules": ["australian rules", "aussie rules"],
  "rugby-league": ["rugby league"],
  badminton: ["badminton"],
  "water-polo": ["water polo"],
  "field-hockey": ["field hockey"],
  "table-tennis": ["table tennis", "ping pong"],
  "beach-soccer": ["beach soccer"],
  mma: ["mma", "mixed martial arts"],
  netball: ["netball"],
  esports: ["esports", "e-sports"]
};

function normalizeSport(value) {
  const input = String(value || "").toLowerCase().trim();

  if (!input) return null;

  for (const [sport, aliases] of Object.entries(SPORTS)) {
    if (sport === input || aliases.includes(input)) {
      return sport;
    }
  }

  return null;
}

function detectSport(message, explicitSport = "") {
  const explicit = normalizeSport(explicitSport);
  if (explicit) return explicit;

  const text = String(message || "").toLowerCase();

  for (const [sport, aliases] of Object.entries(SPORTS)) {
    if (aliases.some(alias => {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`\\b${escaped}\\b`, "i").test(text);
    })) {
      return sport;
    }
  }

  return null;
}

/* =====================================
   CACHE
===================================== */

function cacheGet(key) {
  const item = sportsCache.get(key);

  if (!item) return null;

  if (Date.now() > item.expires) {
    sportsCache.delete(key);
    return null;
  }

  return item.value;
}

function cacheSet(key, value, seconds = 60) {
  sportsCache.set(key, {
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

      throw new Error(
        typeof message === "string" ? message : JSON.stringify(message)
      );
    }

    return data;
  } finally {
    clearTimeout(timer);
  }
}

/* =====================================
   API.SH REQUEST
===================================== */

async function sportsRequest(endpoint, params = {}) {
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
   QUESTION DETECTION
===================================== */

function needsSports(message) {
  const text = String(message || "").toLowerCase();

  const keywords =
    /\b(score|scores|scored|result|results|fixture|fixtures|standings|league table|match|matches|game|games|live|tournament|competition|championship|playoff|play-offs|season|won|winner|goals|points|sets|innings|rounds|ranking|rankings)\b/i;

  const sport = detectSport(text);

  const teamTerms =
    /\b(team|club|fc|united|city|arsenal|chelsea|liverpool|barcelona|madrid|warriors|lakers|celtics|yankees|dodgers|chiefs|patriots|eagles|cricket|tennis|football|soccer|basketball|baseball|rugby|volleyball|hockey|badminton|boxing|mma|netball)\b/i;

  return Boolean(sport || keywords.test(text) && teamTerms.test(text));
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
  const text = String(message || "").toLowerCase();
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
  if (!range) return true;

  const value =
    match?.start_time ||
    match?.startTime ||
    match?.date;

  if (!value) return false;

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return false;

  return date >= range.start && date < range.end;
}

/* =====================================
   TEAM NAME EXTRACTION
===================================== */

function cleanTeamQuery(value) {
  return String(value || "")
    .replace(/\b(what|was|were|is|are|the|score|scores|result|results|of|for|against|versus|vs|football|soccer|basketball|tennis|baseball|rugby|volleyball|hockey|cricket|badminton|boxing|mma|team|club|match|matches|game|games|played|play|playing|yesterday|today|tomorrow|last|week|year|this|season|in|on|at|show|me|tell|give|find|check|please|who|won|between|latest|recent|finished|final|live|current|currently|right|now|their|its|did|do|has|have|how|many|goals|goal|scored|points|sets|innings|standings|fixture|fixtures|upcoming|next)\b/gi, " ")
    .replace(/\b20\d{2}\b/g, " ")
    .replace(/[?!,.:;()[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTeamQueries(message) {
  let text = String(message || "").trim();

  text = text.replace(
    /^(?:please\s+)?(?:can you\s+)?(?:tell me\s+)?(?:what was|what is|what's|show me|check|find|give me|who won|what happened to)\s+/i,
    ""
  );

  text = text.replace(
    /^(?:the\s+)?(?:score|result|results|fixtures|matches)\s+(?:of|for)\s+/i,
    ""
  );

  text = text.replace(
    /\s+(?:score|result|results|match|matches|game|games|goals|points|sets|innings|today|yesterday|tomorrow|last week|last year|this year|in 20\d{2})\s*[?!.,]*$/i,
    ""
  );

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
   TEAM NAME MATCHING
===================================== */

function normalizeName(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/['’]/g, "")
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

  const wantedWords = wanted.split(" ");
  const nameWords = name.split(" ");

  const matching = wantedWords.filter(word =>
    nameWords.includes(word)
  ).length;

  const coverage =
    matching / Math.max(wantedWords.length, 1);

  const exactWordMatch =
    wantedWords.every(word => nameWords.includes(word));

  if (exactWordMatch) return 95;

  if (name.startsWith(wanted)) return 85;

  if (wanted.startsWith(name)) return 75;

  return Math.round(coverage * 65);
}

/* =====================================
   DYNAMIC TEAM SEARCH
   MEN AND WOMEN ARE BOTH INCLUDED
===================================== */

async function findSportsTeams(query, sport = null) {
  const cacheKey =
    `teams:${normalizeName(query)}:${sport || "all"}`;

  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const variants = [
    String(query || "").trim()
  ];

  const shortened = String(query || "")
    .replace(/^(?:os|of|the|team)\s+/i, "")
    .trim();

  if (shortened && shortened !== query) {
    variants.push(shortened);
  }

  let allTeams = [];

  for (const searchQuery of [...new Set(variants)]) {
    const data = await sportsRequest("search", {
      q: searchQuery,
      type: "teams",
      ...(sport ? { sport } : {})
    });

    const results = Array.isArray(data.results)
      ? data.results
      : [];

    allTeams.push(...results.filter(item =>
      String(item.type || "").toLowerCase() === "team" &&
      item.id &&
      item.name
    ));
  }

  // Remove duplicate team IDs.
  const unique = [
    ...new Map(
      allTeams.map(team => [String(team.id), team])
    ).values()
  ];

  const ranked = unique
    .map(team => ({
      ...team,
      score: Math.max(
        ...variants.map(variant => teamScore(team, variant))
      )
    }))
    .filter(team => team.score >= 35)
    .sort((a, b) => b.score - a.score);

  if (!ranked.length) return [];

  // Keep close matches so that men and women are not silently excluded.
  const bestScore = ranked[0].score;

  const candidates = ranked
    .filter(team => team.score >= Math.max(35, bestScore - 12))
    .slice(0, 10)
    .map(team => ({
      id: team.id,
      name: team.name,
      sport: team.sport || "",
      country: team.country || "",
      gender: team.gender || "",
      score: team.score
    }));

  cacheSet(cacheKey, candidates, 1800);

  return candidates;
}

function chooseTeam(candidates, query) {
  if (!candidates.length) return null;

  const exact = candidates.filter(team =>
    normalizeName(team.name) === normalizeName(query)
  );

  if (exact.length === 1) return exact[0];

  // If multiple exact results exist, preserve both genders.
  if (exact.length > 1) {
    return {
      ambiguous: true,
      candidates: exact
    };
  }

  const best = candidates[0];

  const close = candidates.filter(team =>
    team.score >= best.score - 5
  );

  if (close.length > 1) {
    return {
      ambiguous: true,
      candidates: close
    };
  }

  return best;
}

/* =====================================
   TEAM RESULTS
===================================== */

async function getTeamResults(teamId, sport, requestedRange = null) {
  const allMatches = [];
  let page = 0;

  const MAX_PAGES = 12;

  for (let count = 0; count < MAX_PAGES; count++) {
    const data = await sportsRequest("team/results", {
      team_id: teamId,
      sport,
      page
    });

    const matches = Array.isArray(data.matches)
      ? data.matches
      : [];

    if (!matches.length) break;

    allMatches.push(...matches);

    if (requestedRange) {
      const dates = matches
        .map(match => new Date(
          match.start_time || match.startTime || match.date
        ).getTime())
        .filter(Number.isFinite);

      if (
        dates.length &&
        Math.min(...dates) < requestedRange.start.getTime()
      ) {
        break;
      }
    }

    const nextPage = data.next_page;

    if (nextPage === null || nextPage === undefined) break;

    page = Number(nextPage);

    if (!Number.isInteger(page) || page <= 0) break;
  }

  return allMatches;
}

/* =====================================
   TEAM FIXTURES
===================================== */

async function getTeamFixtures(teamId, sport) {
  const data = await sportsRequest("team/fixtures", {
    team_id: teamId,
    sport
  });

  return Array.isArray(data.matches)
    ? data.matches
    : [];
}

/* =====================================
   LIVE MATCHES
===================================== */

async function getLiveMatches(sport) {
  const data = await sportsRequest("live", { sport });

  return Array.isArray(data.matches)
    ? data.matches
    : [];
}

/* =====================================
   OPPONENT FILTER
===================================== */

function filterOpponent(matches, opponentQuery) {
  const wanted = normalizeName(opponentQuery);

  return matches.filter(match => {
    const home = normalizeName(match.home_team?.name);
    const away = normalizeName(match.away_team?.name);

    return (
      home === wanted ||
      away === wanted ||
      home.includes(wanted) ||
      away.includes(wanted)
    );
  });
}

/* =====================================
   SPORTS CONTEXT
===================================== */

async function getSportsContext(message, requestedSport = "") {
  const sport = detectSport(message, requestedSport);

  if (!sport) {
    return {
      type: "sport_not_identified",
      message: "Please specify the sport, such as football, basketball, tennis or cricket."
    };
  }

  const range = getRequestedDateRange(message);
  const teamQueries = extractTeamQueries(message);

  if (!teamQueries.length) {
    if (isLiveQuestion(message)) {
      return {
        type: "live_matches",
        sport,
        matches: await getLiveMatches(sport)
      };
    }

    return {
      type: "no_team_found",
      sport,
      message: "No team name could be extracted."
    };
  }

  const selectedTeams = [];

  for (const query of teamQueries.slice(0, 2)) {
    const candidates = await findSportsTeams(query, sport);

    const team = chooseTeam(candidates, query);

    if (!team) {
      return {
        type: "team_not_found",
        sport,
        searched: query,
        message: `No matching team was found for "${query}".`
      };
    }

    if (team.ambiguous) {
      return {
        type: "ambiguous_team",
        sport,
        searched: query,
        candidates: team.candidates
      };
    }

    selectedTeams.push(team);
  }

  if (selectedTeams.length === 2) {
    const [first, second] = selectedTeams;

    const results = await getTeamResults(
      first.id,
      sport,
      range
    );

    const matches = filterOpponent(results, second.name)
      .filter(match => matchIsInRange(match, range));

    return {
      type: "head_to_head_results",
      sport,
      teams: selectedTeams,
      requestedRange: range,
      matches: matches.slice(0, 30)
    };
  }

  const team = selectedTeams[0];

  if (isLiveQuestion(message)) {
    const live = await getLiveMatches(sport);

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
      sport,
      team,
      matches
    };
  }

  if (isFixtureQuestion(message)) {
    const matches = await getTeamFixtures(team.id, sport);

    return {
      type: "team_fixtures",
      sport,
      team,
      matches: matches.slice(0, 30)
    };
  }

  const results = await getTeamResults(
    team.id,
    sport,
    range
  );

  const filtered = results.filter(match =>
    matchIsInRange(match, range)
  );

  return {
    type: "team_results",
    sport,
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

SPORTS RULES:
- Use supplied API.SH data for sports scores and results.
- Supported sports include football, tennis, basketball, hockey, American football, baseball, handball, rugby, floorball, bandy, futsal, volleyball, cricket, darts, snooker, boxing, beach volleyball, Australian rules, rugby league, badminton, water polo, field hockey, table tennis, beach soccer, MMA, netball and esports.
- Support both men's and women's teams whenever the data source provides them.
- Never automatically exclude a team because of its gender.
- Distinguish teams with similar names using their country, sport and gender.
- Never confuse senior, youth, reserve, men's or women's teams.
- If several teams match, show the candidates and ask the user to choose.
- Use the requested sport and date range.
- Distinguish live matches, finished matches and upcoming fixtures.
- Never invent scores or results.
- If no matching result is supplied, say that the data source returned no matching result. Do not claim that no match was played.
- Do not claim historical results are complete if only some pages were retrieved.
- Include match dates and competitions when available.
- If the sports service fails, explain that the data service could not be reached.
- Present sports results in clear Markdown tables whenever appropriate.

IDENTITY:
-If asked who created you, answer:
"Shadow Born AI was created by Shadow Born (Jeremiah Abiola), part of Think Fast production."
-If askes who created your creator, answer:
"My creator was created by Almighty God and it is God that created all human being and other creatures."
-If asked who is the mother of your creator or shadow born, answer:
"Mother of my creator is Abiola kehinde oluwabukola."
Do not claim to be ChatGPT or mention OpenAI as your creator.
`;

/* =====================================
   GROQ AI REQUEST
===================================== */

async function askGroq(messages, sportsContext = "", webContext = "") {
  if (!GROQ_API_KEY) {
    throw new Error("GROQ_API_KEY is missing from Render.");
  }

  const contextMessage = [
    sportsContext
      ? `SPORTS DATA:\n${JSON.stringify(sportsContext)}`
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
    sportsConfigured: Boolean(APISH_API_KEY),
    supportedSports: Object.keys(SPORTS)
  });
});

/* =====================================
   SPORTS SEARCH API
===================================== */

app.get("/api/sports/search", async (req, res) => {
  try {
    const query = String(req.query.q || req.query.team || "").trim();
    const sport = detectSport("", req.query.sport);

    if (!query) {
      return res.status(400).json({
        success: false,
        message: "Enter a team name."
      });
    }

    const teams = await findSportsTeams(query, sport);

    if (!teams.length) {
      return res.status(404).json({
        success: false,
        message: "No matching teams were found."
      });
    }

    res.json({
      success: true,
      query,
      sport: sport || "all",
      teams
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/* =====================================
   SPORTS HISTORY API
===================================== */

app.get("/api/sports/history", async (req, res) => {
  try {
    const query = String(req.query.team || "").trim();
    const sport = detectSport("", req.query.sport);

    const year = Number(req.query.year);

    if (!query || !sport) {
      return res.status(400).json({
        success: false,
        message: "Enter a team name and sport."
      });
    }

    const candidates = await findSportsTeams(query, sport);
    const team = chooseTeam(candidates, query);

    if (!team) {
      return res.status(404).json({
        success: false,
        message: "Team not found."
      });
    }

    if (team.ambiguous) {
      return res.status(409).json({
        success: false,
        message: "More than one team matched. Select the correct team.",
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

    const matches = await getTeamResults(
      team.id,
      sport,
      range
    );

    res.json({
      success: true,
      team,
      sport,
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
   SPORTS LIVE API
===================================== */

app.get("/api/sports/live", async (req, res) => {
  try {
    const sport = detectSport("", req.query.sport);

    if (!sport) {
      return res.status(400).json({
        success: false,
        message: "Enter a supported sport."
      });
    }

    const matches = await getLiveMatches(sport);

    res.json({
      success: true,
      sport,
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
   SPORTS FIXTURES API
===================================== */

app.get("/api/sports/fixtures", async (req, res) => {
  try {
    const query = String(req.query.team || "").trim();
    const sport = detectSport("", req.query.sport);

    if (!query || !sport) {
      return res.status(400).json({
        success: false,
        message: "Enter a team name and sport."
      });
    }

    const candidates = await findSportsTeams(query, sport);
    const team = chooseTeam(candidates, query);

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

    const matches = await getTeamFixtures(team.id, sport);

    res.json({
      success: true,
      sport,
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
   BACKWARD-COMPATIBLE FOOTBALL ROUTES
===================================== */

app.get("/api/football/search", async (req, res) => {
  try {
    const query = String(req.query.q || req.query.team || "").trim();

    if (!query) {
      return res.status(400).json({
        success: false,
        message: "Enter a team name."
      });
    }

    const teams = await findSportsTeams(query, "football");

    if (!teams.length) {
      return res.status(404).json({
        success: false,
        message: "No matching team was found."
      });
    }

    res.json({
      success: true,
      teams
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

app.get("/api/football/history", async (req, res) => {
  req.query.sport = "football";

  try {
    const query = String(req.query.team || "").trim();
    const year = Number(req.query.year);

    const candidates = await findSportsTeams(query, "football");
    const team = chooseTeam(candidates, query);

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

    const matches = await getTeamResults(
      team.id,
      "football",
      range
    );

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

app.get("/api/football/live", async (req, res) => {
  try {
    const matches = await getLiveMatches("football");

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

app.get("/api/football/fixtures", async (req, res) => {
  try {
    const query = String(req.query.team || "").trim();

    const candidates = await findSportsTeams(query, "football");
    const team = chooseTeam(candidates, query);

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

    const matches = await getTeamFixtures(team.id, "football");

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

    const messages = incomingMessages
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

    let sportsContext = "";
    let webContext = "";

    if (needsSports(message)) {
      try {
        sportsContext = await getSportsContext(message);
      } catch (error) {
        console.error("Sports error:", error.message);

        sportsContext = {
          type: "sports_api_error",
          message: error.message,
          instruction: "Do not invent scores. Explain that the sports data service could not be reached."
        };
      }
    }

    if (
      !needsSports(message) &&
      needsWebSearch(message)
    ) {
      webContext = await searchWeb(message);
    }

    const reply = await askGroq(
      messages,
      sportsContext,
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
    `Shadow Born AI multi-sports backend running on port ${PORT}`
  );
});
