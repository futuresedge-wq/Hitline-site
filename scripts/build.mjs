// Builds the props dataset: lines (The Odds API) + game logs (NHL API, nflverse) + injuries (ESPN, unofficial).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
// NHL game logs are cached between runs (last season never changes; this season is refreshed after 12h)
const LOGS = {};
// Time budget: when it runs out, uncached players are skipped (they get picked up on the next run) so the site still publishes
let START = Date.now();
const budgetMs = () => Number(process.env.BUILD_MINUTES || 15) * 60000;
let FETCHED = 0;
let CUR = '';
export function loadCache(path) { try { Object.assign(LOGS, JSON.parse(readFileSync(path, 'utf8'))); } catch {} }
export function saveCache(path) { try { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(LOGS)); } catch {} }
const ODDS = 'https://api.the-odds-api.com/v4';
const NHLAPI = 'https://api-web.nhle.com/v1';
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
const MLBAPI = 'https://statsapi.mlb.com/api/v1';
const MARKETS = {
  nhl: { key: 'icehockey_nhl', espn: 'hockey/nhl', list: {
    player_shots_on_goal: ['Shots on goal', 'shots'], player_points: ['Points', 'points'], player_assists: ['Assists', 'assists'],
    player_goals: ['Goals', 'goals'], player_power_play_points: ['Power play points', 'powerPlayPoints'], player_blocked_shots: ['Blocked shots', 'blockedShots'],
    player_goals_2plus: ['Goals', 'goals'], player_points_1plus: ['Points', 'points'], player_points_2plus: ['Points', 'points'], player_points_3plus: ['Points', 'points'], goalie_saves: ['Saves', 'saves'] } },
  mlb: { key: 'baseball_mlb', espn: 'baseball/mlb', list: {
    batter_hits: ['Hits', 'hits', 'hitting'], batter_total_bases: ['Total bases', 'totalBases', 'hitting'], batter_home_runs: ['Home runs', 'homeRuns', 'hitting'],
    batter_rbis: ['RBIs', 'rbi', 'hitting'], batter_runs_scored: ['Runs', 'runs', 'hitting'], batter_hits_runs_rbis: ['Hits + runs + RBIs', 'hrr', 'hitting'],
    pitcher_strikeouts: ['Pitcher strikeouts', 'strikeOuts', 'pitching'], pitcher_outs: ['Pitcher outs', 'outs', 'pitching'] } },
  nba: { key: 'basketball_nba', espn: 'basketball/nba', list: {
    player_points: ['Points', 'pts'], player_rebounds: ['Rebounds', 'reb'], player_assists: ['Assists', 'ast'], player_threes: ['3-pointers made', 'fg3'],
    player_points_rebounds_assists: ['Pts + reb + ast', 'pra'], player_points_rebounds: ['Pts + reb', 'pr'], player_points_assists: ['Pts + ast', 'pa'], player_rebounds_assists: ['Reb + ast', 'ra'],
    player_steals: ['Steals', 'stl'], player_blocks: ['Blocks', 'blk'], player_turnovers: ['Turnovers', 'tov'] } },
  nfl: { key: 'americanfootball_nfl', espn: 'football/nfl', list: {
    player_rush_yds: ['Rushing yards', 'rushing_yards'], player_reception_yds: ['Receiving yards', 'receiving_yards'], player_receptions: ['Receptions', 'receptions'],
    player_pass_yds: ['Passing yards', 'passing_yards'], player_rush_attempts: ['Rush attempts', 'carries'],
    player_pass_tds: ['Passing TDs', 'passing_tds'], player_anytime_td: ['Touchdowns', 'tds'], player_2plus_td: ['Touchdowns', 'tds'] } },
  ncaaf: { key: 'americanfootball_ncaaf', espn: 'football/college-football', list: {
    player_pass_yds: ['Passing yards', 'py'], player_pass_tds: ['Passing TDs', 'ptd'], player_rush_yds: ['Rushing yards', 'ry'],
    player_reception_yds: ['Receiving yards', 'rcy'], player_receptions: ['Receptions', 'rec'],
    player_anytime_td: ['Touchdowns', 'td'], player_2plus_td: ['Touchdowns', 'td'] } },
};
const NFL = { 'Arizona Cardinals':'ARI','Atlanta Falcons':'ATL','Baltimore Ravens':'BAL','Buffalo Bills':'BUF','Carolina Panthers':'CAR','Chicago Bears':'CHI','Cincinnati Bengals':'CIN','Cleveland Browns':'CLE','Dallas Cowboys':'DAL','Denver Broncos':'DEN','Detroit Lions':'DET','Green Bay Packers':'GB','Houston Texans':'HOU','Indianapolis Colts':'IND','Jacksonville Jaguars':'JAX','Kansas City Chiefs':'KC','Las Vegas Raiders':'LV','Los Angeles Chargers':'LAC','Los Angeles Rams':'LA','Miami Dolphins':'MIA','Minnesota Vikings':'MIN','New England Patriots':'NE','New Orleans Saints':'NO','New York Giants':'NYG','New York Jets':'NYJ','Philadelphia Eagles':'PHI','Pittsburgh Steelers':'PIT','San Francisco 49ers':'SF','Seattle Seahawks':'SEA','Tampa Bay Buccaneers':'TB','Tennessee Titans':'TEN','Washington Commanders':'WAS' };
const lev = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
};
const LOGOS = {};
const GAMELINES = {}; // per sport: the raw per-game odds, turned into lines by games.mjs
const DEBUG = {}; // shown in /api/props to help diagnose missing games
const ANYTIME = new Set(['player_goals', 'player_anytime_td', 'batter_home_runs']); // anytime-scorer prices are over 0.5
const ab = (t) => (t === 'LAR' ? 'LA' : t);

const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/-/g, ' ').replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim().replace(/ (jr|sr|ii|iii|iv)$/, '');
const md = (d) => { const [, m, x] = d.split('-'); return `${+m}/${+x}`; };
const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
const GAP = { 'api-web.nhle.com': 250, 'api.collegefootballdata.com': 300, 'site.web.api.espn.com': 120 }; // minimum ms between requests per host
const lastHit = {};
async function gap(url) {
  let h; try { h = new URL(url).host; } catch { return; }
  const min = GAP[h]; if (!min) return;
  const wait = Math.max(0, (lastHit[h] || 0) + min - Date.now());
  lastHit[h] = Date.now() + wait; // reserved synchronously, so concurrent callers queue up
  if (wait) await sleep(wait);
}
// Retries rate-limited (429) requests, honouring Retry-After
const getText = async (url, headers) => {
  for (let i = 0; ; i++) {
    let r;
    await gap(url);
    try { r = await fetch(url, { headers, signal: AbortSignal.timeout(45000) }); }
    catch (e) { if (i < 3) { await sleep(1000 * (i + 1)); continue; } throw e; }
    if ((r.status === 429 || r.status >= 500) && i < 5) { await sleep(Math.min(Number(r.headers.get('retry-after')) || 3 * (i + 1), 30) * 1000); continue; }
    if (!r.ok) throw new Error(`${r.status} ${url.replace(/apiKey=[^&]+/, 'apiKey=***')}`);
    return r.text();
  }
};
const getJson = async (url, headers) => JSON.parse(await getText(url, headers));
async function pool(items, n, fn) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) { const k = i++; try { out[k] = await fn(items[k]); } catch { out[k] = null; } }
  }));
  return out;
}
function csv(t) {
  const split = (l) => { const o = []; let c = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === ',' && !q) { o.push(c); c = ''; } else c += ch; } o.push(c); return o; };
  const lines = t.split(/\r?\n/), h = split(lines[0]);
  return lines.slice(1).filter(Boolean).map((l) => { const v = split(l), r = {}; h.forEach((k, i) => (r[k] = v[i])); return r; });
}

// Over lines from every bookmaker, grouped by player and market
// Each sport can use its own odds provider: NHL_ODDS_BASE_URL / NHL_ODDS_KEY, NFL_ODDS_BASE_URL / NFL_ODDS_KEY.
// Anything unset falls back to ODDS_BASE_URL / ODDS_API_KEY, then to The Odds API.
async function oddsProps(cfg, sport) {
  const U = sport.toUpperCase();
  const key = process.env[`${U}_ODDS_KEY`] || process.env.ODDS_API_KEY;
  const base = process.env[`${U}_ODDS_BASE_URL`] || process.env.ODDS_BASE_URL || ODDS;
  if (!key) throw new Error(`No odds API key set for ${sport} (set ${U}_ODDS_KEY or ODDS_API_KEY)`);
  const regions = process.env.ODDS_REGIONS || 'us', horizon = Number(process.env[`${U}_HORIZON_HOURS`] || process.env.HORIZON_HOURS || 36);
  const events = await getJson(`${base}/sports/${cfg.key}/events?apiKey=${key}`);
  const soon = events.filter((e) => { const h = (new Date(e.commence_time) - Date.now()) / 36e5; return h > -1 && h < horizon; }).slice(0, Number(process.env[`${U}_MAX_EVENTS`] || process.env.MAX_EVENTS || 50));
  const only = (process.env[`${U}_MARKETS`] || process.env.MARKETS || '').split(',').map((x) => x.trim()).filter(Boolean);
  const playerMarkets = Object.keys(cfg.list).filter((k) => !only.length || only.includes(k)).join(',');
  // Game lines (moneyline, spread, total) ride along on the same per-game request, so they cost no extra API calls
  const markets = [playerMarkets, process.env.GAME_LINES === 'off' ? '' : 'h2h,spreads,totals'].filter(Boolean).join(',');
  if (!markets) return [];
  const res = await pool(soon, 1, async (e) => {
    await sleep(300); // one game at a time, spaced out, to stay under burst limits
    try { return { e, o: await getJson(`${base}/sports/${cfg.key}/events/${e.id}/odds?apiKey=${key}&regions=${regions}&markets=${markets}&oddsFormat=american&includeLinks=true`) }; }
    catch (err) { return { e, err: err.message }; }
  });
  console.log(`${sport}: odds for ${soon.length} games fetched, ${Math.round((Date.now() - START) / 1000)}s elapsed`);
  DEBUG[sport] = { eventsListed: events.length, inWindow: soon.length, games: res.map((r) => (r ? `${r.e.away_team} @ ${r.e.home_team}: ${r.err ? 'ERROR ' + r.err : (r.o.bookmakers || []).length + ' books'}` : 'failed')) };
  // Everything the feed returned, before any filtering, so missing markets can be diagnosed
  const seen = {};
  for (const r of res) if (r && r.o) for (const b of r.o.bookmakers || []) for (const m of b.markets || []) {
    const sm = (seen[m.key] = seen[m.key] || { books: [], outcomeNames: [], sample: null });
    if (!sm.books.includes(b.key)) sm.books.push(b.key);
    for (const x of m.outcomes || []) {
      if (!sm.outcomeNames.includes(x.name)) sm.outcomeNames.push(x.name);
      if (!sm.sample) sm.sample = { description: x.description, name: x.name, point: x.point, price: x.price };
    }
  }
  DEBUG[sport].marketsSeen = seen;
  GAMELINES[sport] = { events: res.filter((r) => r && r.e).map((r) => ({ e: r.e, o: r.o || null })), err: res.filter((r) => r && r.err).length };
  const map = new Map();
  // BOOKS=DraftKings,FanDuel,... keeps only those books. If unset, DFS and sweepstakes apps are dropped
  // because their synthetic even-money prices would distort best-odds and edge.
  const allow = (process.env.BOOKS || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  const DFS = /prizepicks|underdog|sleeper|dabble|parlayplay|pick6|fliff|sportzino|thrillzz|courtside/i;
  const okBook = (b) => (allow.length ? allow.includes(String(b.title).toLowerCase()) || allow.includes(String(b.key).toLowerCase()) : !DFS.test(`${b.key} ${b.title}`));
  for (const r of res) {
    if (!r || !r.o) continue;
    for (const b of (r.o.bookmakers || []).filter(okBook)) for (const m of b.markets || []) for (const x of m.outcomes || []) {
      if (!cfg.list[m.key]) continue;
      let who = x.description, line = x.point;
      const ms = /(?:^|_)(\d)plus(?:_|$)/.exec(m.key); // milestone market: 2plus = over 1.5
      if (ms) {
        if (/^(under|no)$/i.test(x.name)) continue;
        who = /^(yes|over)$/i.test(x.name) || /^\d+\+/.test(x.name) ? x.description : x.name;
        line = Number(ms[1]) - 0.5;
      } else if (x.name === 'Over' && x.point != null) { /* normal over/under */ }
      else if (ANYTIME.has(m.key) && x.point == null && !/^(under|no)$/i.test(x.name) && !/^\d+\+/.test(x.name)) {
        who = x.name === 'Yes' ? x.description : x.name; line = 0.5; // anytime goal scorer = over 0.5 goals
      } else continue;
      const pname = String(who || '').replace(/\s*\([^)]*\)\s*$/, '').replace(/^([^,]+),\s*(.+)$/, '$2 $1').trim(); // some feeds append "(TEAM)"
      const k = `${norm(pname)}|${m.key}`;
      if (!map.has(k)) map.set(k, { player: pname, mkey: m.key, event: r.e, books: [] });
      map.get(k).books.push({ book: b.title, line, odds: x.price, link: typeof b.link === 'string' && /^https:\/\//.test(b.link) ? b.link : null });
    }
  }
  // Under prices for ordinary over/under markets (milestone and anytime markets have no under). Matched to the Over by book and line.
  const unders = new Map();
  for (const r of res) {
    if (!r || !r.o) continue;
    for (const b of (r.o.bookmakers || []).filter(okBook)) for (const m of b.markets || []) for (const x of m.outcomes || []) {
      if (!cfg.list[m.key] || x.name !== 'Under' || x.point == null || /(?:^|_)\d+plus(?:_|$)/.test(m.key) || ANYTIME.has(m.key)) continue;
      const k = `${norm(String(x.description || '').replace(/\s*\([^)]*\)\s*$/, '').replace(/^([^,]+),\s*(.+)$/, '$2 $1').trim())}|${m.key}`;
      unders.set(`${k}|${b.title}|${x.point}`, x.price);
    }
  }
  for (const [k, v] of map) for (const b of v.books) { const u = unders.get(`${k}|${b.book}|${b.line}`); if (u != null) b.under = u; }
  return [...map.values()];
}

async function injuries(path) {
  try {
    const d = await getJson(`${ESPN}/${path}/injuries`), m = {};
    for (const t of d.injuries || []) m[norm(t.displayName)] = (t.injuries || []).map((i) => ({ name: norm(i.athlete?.displayName), disp: i.athlete?.displayName || '', status: i.status || '', detail: (i.shortComment || '').slice(0, 90) }));
    return m;
  } catch { return {}; }
}
function inj(m, player, team, opp) {
  const bad = (x) => /out|injured|doubtful/i.test(x.status), list = (k) => m[norm(k)] || [];
  const concern = (x) => /out|doubtful|questionable|day.?to.?day|injured|\bir\b|\bpup\b|suspen|inactive|limited|game.?time/i.test(x.status), self = list(team).find((x) => x.name === norm(player) && concern(x)), fmt = (x) => `${x.disp} (${x.status})`;
  return { self: self ? self.status + (self.detail ? ': ' + self.detail : '') : null, team: list(team).filter(bad).slice(0, 4).map(fmt), opp: list(opp).filter(bad).slice(0, 4).map(fmt) };
}

// Warn when a market had lines but nothing usable came out (usually a missing stat field)
function warn(sport, raw, out, errors) {
  for (const k of Object.keys(MARKETS[sport].list)) {
    if (raw.some((r) => r.mkey === k) && !out.some((p) => p.id.endsWith('-' + k))) errors.push(`${sport}: ${k} had lines but no usable game data (stat field may be missing)`);
  }
  return out;
}

function assemble(sport, r, games, team, opp, home, injMap, teamFull, oppFull) {
  const cnt = {}; r.books.forEach((b) => (cnt[b.line] = (cnt[b.line] || 0) + 1));
  const line = +Object.entries(cnt).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  const books = r.books.slice().sort((a, b) => b.odds - a.odds);
  const ub = books.filter((b) => b.line === line && b.under != null), ubet = ub.filter((b) => !/pinnacle/i.test(b.book)), uSrc = ubet.length ? ubet : ub;
  const uBest = uSrc.slice().sort((a, b) => (b.under > 0 ? 1 + b.under / 100 : 1 + 100 / -b.under) - (a.under > 0 ? 1 + a.under / 100 : 1 + 100 / -a.under))[0];
  return { uodds: uBest ? uBest.under : null, id: `${sport}-${norm(r.player).replace(/ /g, '_')}-${r.mkey}`, sport, player: r.player, team, opp, home, start: r.event.commence_time,
    market: MARKETS[sport].list[r.mkey][0], line, odds: (books.find((b) => b.line === line && !/pinnacle/i.test(b.book)) || books.find((b) => b.line === line)).odds, books, games, injury: inj(injMap, r.player, teamFull, oppFull) };
}

// Stats missing from the NHL game log are read from each game's boxscore instead
const BOX = new Set(['blockedShots']);
const boxes = new Map();
async function boxStat(gid, pid, stat) {
  if (Date.now() - START > budgetMs()) return null;
  if (!boxes.has(gid)) boxes.set(gid, getJson(`${NHLAPI}/gamecenter/${gid}/boxscore`).catch(() => null));
  const b = await boxes.get(gid);
  if (!b) return null;
  const ps = ['homeTeam', 'awayTeam'].flatMap((t) => ['forwards', 'defense'].flatMap((k) => b.playerByGameStats?.[t]?.[k] || []));
  return ps.find((p) => p.playerId === pid)?.[stat] ?? null;
}

async function nhl(errors) {
  const cfg = MARKETS.nhl, raw = await oddsProps(cfg, 'nhl');
  if (!raw.length) return [];
  const st = await getJson(`${NHLAPI}/standings/now`);
  const teams = st.standings.map((t) => ({ abbr: t.teamAbbrev.default, common: t.teamCommonName.default }));
  const abbr = (full) => teams.find((t) => full.endsWith(t.common))?.abbr;
  const need = new Set(); raw.forEach((r) => [r.event.home_team, r.event.away_team].forEach((t) => need.add(abbr(t)))); need.delete(undefined);
  const rosters = {};
  await pool([...need], 6, async (a) => { const d = await getJson(`${NHLAPI}/roster/${a}/current`); rosters[a] = new Map([...d.forwards, ...d.defensemen, ...(d.goalies || [])].map((p) => [norm(`${p.firstName.default} ${p.lastName.default}`), p.id])); });
  const injMap = await injuries(cfg.espn);
  const now = new Date(), y = now.getFullYear(), s = now.getMonth() >= 8 ? y : y - 1, seasons = [`${s}${s + 1}`, `${s - 1}${s}`];
  const cache = new Map();
  const logs = (id) => { if (!cache.has(id)) cache.set(id, (async () => {
    let all = [];
    for (const se of seasons) {
      const k = `${id}:${se}`, c = LOGS[k], stale = se === seasons[0] && (!c || Date.now() - c.t > 12 * 36e5);
      let rows = c && !stale ? c.rows : null;
      if (!rows && Date.now() - START > budgetMs()) { (DEBUG.budgetHit = DEBUG.budgetHit || {})[CUR] = true; rows = c ? c.rows : []; }
      if (!rows) {
        try {
          rows = ((await getJson(`${NHLAPI}/player/${id}/game-log/${se}/2`)).gameLog || [])
            .filter((x) => String(x.gameId).slice(4, 6) === '02')
            .sort((a, b) => b.gameDate.localeCompare(a.gameDate)).slice(0, 25)
            .map((x) => ({ gameId: x.gameId, gameDate: x.gameDate, opponentAbbrev: x.opponentAbbrev, homeRoadFlag: x.homeRoadFlag, goals: x.goals, assists: x.assists, points: x.points, shots: x.shots, shotsAgainst: x.shotsAgainst, goalsAgainst: x.goalsAgainst, gamesStarted: x.gamesStarted }));
          LOGS[k] = { t: Date.now(), rows };
          if (++FETCHED % 25 === 0) console.log(`nhl: fetched ${FETCHED} game logs, ${Math.round((Date.now() - START) / 1000)}s elapsed`);
        } catch (e) { const L = (DEBUG.logErrors = DEBUG.logErrors || []); if (L.length < 10) L.push(`${id} ${se}: ${e.message}`); rows = c ? c.rows : []; }
      }
      all = all.concat(rows);
      if (all.length >= 20) break;
    }
    return all.sort((a, b) => b.gameDate.localeCompare(a.gameDate));
  })()); return cache.get(id); };
  const drops = { noRoster: [], shortLog: [] };
  const findId = (m, n) => {
    if (!m) return null;
    if (m.has(n)) return m.get(n);
    const [f, ...rest] = n.split(' '), l = rest.join(' ');
    const c = [...m].filter(([rn]) => { const [rf, ...rr] = rn.split(' '); return rr.join(' ') === l && rf[0] === f[0]; });
    if (c.length === 1) return c[0][1];
    // last resort: same first initial and a last name one typo away (e.g. Trochek vs Trocheck)
    const near = [...m].filter(([rn]) => { const [rf, ...rr] = rn.split(' '); return rf[0] === f[0] && lev(rr.join(' '), l) <= 1; });
    return near.length === 1 ? near[0][1] : null;
  };
  const res = await pool(raw, 8, async (r) => {
    const e = r.event, h = abbr(e.home_team), a = abbr(e.away_team), n = norm(r.player);
    const hid = findId(rosters[h], n), aid = findId(rosters[a], n), side = hid ? 'home' : aid ? 'away' : null;
    if (!side) { drops.noRoster.push(r.player); return null; }
    const stat = cfg.list[r.mkey][1];
    const pid = side === 'home' ? hid : aid;
    const allRows = await logs(pid);
    const rowsL = (stat === 'saves' ? allRows.filter((x) => x.gamesStarted === undefined || x.gamesStarted === 1) : allRows).slice(0, 20), g = [];
    for (const x of rowsL) {
      const v = BOX.has(stat) ? await boxStat(x.gameId, pid, stat) : stat === 'saves' ? (x.shotsAgainst != null && x.goalsAgainst != null ? x.shotsAgainst - x.goalsAgainst : null) : x[stat];
      if (v != null) g.push({ v, opp: x.opponentAbbrev, home: x.homeRoadFlag === 'H', date: md(x.gameDate) });
    }
    if (g.length < 5) { drops.shortLog.push(r.player); return null; }
    return side === 'home' ? assemble('nhl', r, g, h, a, true, injMap, e.home_team, e.away_team) : assemble('nhl', r, g, a, h, false, injMap, e.away_team, e.home_team);
  });
  DEBUG.nhlDropped = { noRoster: drops.noRoster.slice(0, 15), shortLog: drops.shortLog.slice(0, 15) };
  return warn('nhl', raw, res.filter(Boolean), errors);
}

async function mlb(errors) {
  const cfg = MARKETS.mlb, raw = await oddsProps(cfg, 'mlb');
  if (!raw.length) return [];
  const tl = (await getJson(`${MLBAPI}/teams?sportId=1`)).teams;
  const byId = new Map(tl.map((t) => [t.id, t]));
  const findTeam = (full) => { const n = norm(full); return tl.find((t) => norm(t.name) === n) || tl.find((t) => n.endsWith(norm(t.teamName))); };
  const need = new Map(); raw.forEach((r) => [r.event.home_team, r.event.away_team].forEach((t) => { const x = findTeam(t); if (x) need.set(x.id, x); }));
  const rosters = {};
  await pool([...need.keys()], 6, async (id) => { const d = await getJson(`${MLBAPI}/teams/${id}/roster?rosterType=active`); rosters[id] = new Map((d.roster || []).map((p) => [norm(p.person.fullName), p.person.id])); });
  const injMap = await injuries(cfg.espn);
  const now = new Date(), y = now.getMonth() >= 1 ? now.getFullYear() : now.getFullYear() - 1, seasons = [y, y - 1];
  const cache = new Map();
  const logs = (id, group) => { const ck = `${id}:${group}`; if (!cache.has(ck)) cache.set(ck, (async () => {
    let all = [];
    for (const se of seasons) {
      const k = `mlb:${id}:${group}:${se}`, c = LOGS[k], stale = se === seasons[0] && (!c || Date.now() - c.t > 12 * 36e5);
      let rows = c && !stale ? c.rows : null;
      if (!rows && Date.now() - START > budgetMs()) { (DEBUG.budgetHit = DEBUG.budgetHit || {})[CUR] = true; rows = c ? c.rows : []; }
      if (!rows) {
        try {
          const d = await getJson(`${MLBAPI}/people/${id}/stats?stats=gameLog&group=${group}&season=${se}&gameType=R`);
          if (!DEBUG.mlbLogSample) DEBUG.mlbLogSample = { id, group, season: se, splits: (d.stats?.[0]?.splits || []).length, firstDate: d.stats?.[0]?.splits?.[0]?.date || null };
          rows = ((d.stats?.[0]?.splits) || []).map((x) => ({ date: x.date, home: x.isHome, oppId: x.opponent?.id, st: x.stat || {} }))
            .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 25)
            .map((x) => ({ date: x.date, home: x.home, oppId: x.oppId, hits: x.st.hits, totalBases: x.st.totalBases, homeRuns: x.st.homeRuns, rbi: x.st.rbi, runs: x.st.runs, strikeOuts: x.st.strikeOuts, ip: x.st.inningsPitched, gs: x.st.gamesStarted }));
          LOGS[k] = { t: Date.now(), rows };
          if (++FETCHED % 25 === 0) console.log(`mlb: fetched ${FETCHED} game logs, ${Math.round((Date.now() - START) / 1000)}s elapsed`);
        } catch (e) { const L = (DEBUG.logErrors = DEBUG.logErrors || []); if (L.length < 10) L.push(`mlb ${id} ${se}: ${e.message}`); rows = c ? c.rows : []; }
      }
      all = all.concat(rows);
      if (all.length >= 20) break;
    }
    return all.sort((a, b) => b.date.localeCompare(a.date));
  })()); return cache.get(ck); };
  const outsOf = (ip) => { if (ip == null) return null; const [w, f = '0'] = String(ip).split('.'); return Number(w) * 3 + Number(f); };
  const drops = { noRoster: [], shortLog: [] };
  const findId = (m, n) => {
    if (!m) return null;
    if (m.has(n)) return m.get(n);
    const [f, ...rest] = n.split(' '), l = rest.join(' ');
    const c = [...m].filter(([rn]) => { const [rf, ...rr] = rn.split(' '); return rr.join(' ') === l && rf[0] === f[0]; });
    if (c.length === 1) return c[0][1];
    const near = [...m].filter(([rn]) => { const [rf, ...rr] = rn.split(' '); return rf[0] === f[0] && lev(rr.join(' '), l) <= 1; });
    return near.length === 1 ? near[0][1] : null;
  };
  const res = await pool(raw, 8, async (r) => { try {
    const e = r.event, ht = findTeam(e.home_team), at = findTeam(e.away_team), n = norm(r.player);
    if (!ht || !at) { drops.noRoster.push(`${r.player} (team?)`); return null; }
    const hid = findId(rosters[ht.id], n), aid = findId(rosters[at.id], n), side = hid ? 'home' : aid ? 'away' : null;
    if (!side) { drops.noRoster.push(r.player); return null; }
    const [, stat, group] = cfg.list[r.mkey], pid = side === 'home' ? hid : aid;
    let rowsL = await logs(pid, group);
    if (group === 'pitching') rowsL = rowsL.filter((x) => x.gs === undefined || x.gs === 1);
    const g = [];
    for (const x of rowsL.slice(0, 20)) {
      const v = stat === 'hrr' ? (x.hits == null || x.runs == null || x.rbi == null ? null : x.hits + x.runs + x.rbi) : stat === 'outs' ? outsOf(x.ip) : x[stat];
      if (v != null) g.push({ v, opp: byId.get(x.oppId)?.abbreviation || '?', home: !!x.home, date: md(x.date) });
    }
    if (g.length < 5) { drops.shortLog.push(r.player); return null; }
    const mine = side === 'home' ? ht : at, theirs = side === 'home' ? at : ht;
    return assemble('mlb', r, g, mine.abbreviation, theirs.abbreviation, side === 'home', injMap, mine.name, theirs.name);
  } catch (err) { (DEBUG.mlbErrors = DEBUG.mlbErrors || []).length < 8 && DEBUG.mlbErrors.push(`${r.player}: ${err.message}`); return null; } });
  DEBUG.mlbRosterSizes = Object.fromEntries([...need.values()].map((t) => [t.abbreviation, rosters[t.id]?.size ?? 0]));
  DEBUG.mlbDropped = { noRoster: drops.noRoster.slice(0, 15), shortLog: drops.shortLog.slice(0, 15) };
  return warn('mlb', raw, res.filter(Boolean), errors);
}

/* ---------- NBA: team list and rosters from ESPN's public API, game logs from its athlete gamelog ---------- */
let NBAD = null;
export const nbaSeason = () => { const n = new Date(); return n.getMonth() >= 8 ? n.getFullYear() + 1 : n.getFullYear(); }; // ESPN names a season by the year it ends
export async function nbaData() {
  if (NBAD) return NBAD;
  const d = await getJson(`${ESPN}/basketball/nba/teams?limit=40`);
  const teams = ((d.sports || [])[0]?.leagues || [])[0]?.teams?.map((x) => x.team).filter(Boolean).map((t) => ({ id: String(t.id), abbr: t.abbreviation, full: t.displayName, name: t.name })) || [];
  if (!teams.length) throw new Error('nba: ESPN returned no teams');
  // "Los Angeles Clippers" (odds feed) is "LA Clippers" at ESPN, so fall back to the nickname
  const find = (full) => { const n = norm(full); return teams.find((t) => norm(t.full) === n) || teams.find((t) => n.endsWith(norm(t.name))) || null; };
  return (NBAD = { teams, find, season: nbaSeason() });
}
const etDate = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(iso)); // YYYY-MM-DD, the date US fans know the game by
const sn = (x) => { if (x == null || x === '') return null; const v = Number(typeof x === 'object' ? (x.value ?? x.displayValue) : x); return Number.isFinite(v) ? v : null; };
// ESPN's gamelog lists stats by column label (MIN, FG, 3PT, REB, AST, ...). Read them by label so a reordered column cannot shift the numbers.
export function parseNbaLog(d) {
  const L = d.labels || [], ix = (l) => L.indexOf(l), iM = ix('MIN'), iP = ix('PTS'), iR = ix('REB'), iA = ix('AST'), i3 = ix('3PT'), iS = ix('STL'), iB = ix('BLK'), iT = ix('TO');
  const rows = [];
  for (const st of d.seasonTypes || []) {
    if (!/regular/i.test(st.displayName || '')) continue;
    for (const cat of st.categories || []) for (const ev of cat.events || []) {
      const m = (d.events || {})[ev.eventId], s = ev.stats || [];
      if (!m || !s.length) continue;
      const at = (i) => (i < 0 ? null : sn(s[i])), mins = at(iM);
      if (iM >= 0 && !mins) continue; // did not play
      const t3 = i3 < 0 ? null : parseInt(String(s[i3]).split('-')[0], 10);
      rows.push({ date: etDate(m.gameDate), opp: m.opponent?.abbreviation || '?', home: m.atVsOrVs !== '@', pts: at(iP), reb: at(iR), ast: at(iA), fg3: Number.isFinite(t3) ? t3 : null, stl: at(iS), blk: at(iB), tov: at(iT) });
    }
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 25);
}
const nbaVal = (x, stat) => {
  const sum = (...k) => (k.some((z) => x[z] == null) ? null : k.reduce((t, z) => t + x[z], 0));
  return { pra: () => sum('pts', 'reb', 'ast'), pr: () => sum('pts', 'reb'), pa: () => sum('pts', 'ast'), ra: () => sum('reb', 'ast') }[stat]?.() ?? x[stat];
};
function findPid(m, n) {
  if (!m) return null;
  if (m.has(n)) return m.get(n);
  const [f, ...rest] = n.split(' '), l = rest.join(' ');
  const c = [...m].filter(([rn]) => { const [rf, ...rr] = rn.split(' '); return rr.join(' ') === l && rf[0] === f[0]; });
  if (c.length === 1) return c[0][1];
  const near = [...m].filter(([rn]) => { const [rf, ...rr] = rn.split(' '); return rf[0] === f[0] && lev(rr.join(' '), l) <= 1; });
  return near.length === 1 ? near[0][1] : null;
}
async function nba(errors) {
  const cfg = MARKETS.nba, raw = await oddsProps(cfg, 'nba');
  if (!raw.length) return [];
  const { find, season } = await nbaData(), seasons = [season, season - 1];
  const need = new Map(); raw.forEach((r) => [r.event.home_team, r.event.away_team].forEach((t) => { const x = find(t); if (x) need.set(x.id, x); }));
  const rosters = {};
  await pool([...need.keys()], 6, async (id) => {
    const d = await getJson(`${ESPN}/basketball/nba/teams/${id}/roster`);
    rosters[id] = new Map((d.athletes || []).flatMap((a) => a.items || [a]).filter((p) => p && p.id).map((p) => [norm(p.fullName || p.displayName), String(p.id)]));
  });
  DEBUG.nbaRosterSizes = Object.fromEntries([...need.values()].map((t) => [t.abbr, rosters[t.id]?.size ?? 0]));
  const injMap = await injuries(cfg.espn);
  const cache = new Map();
  const logs = (id) => { if (!cache.has(id)) cache.set(id, (async () => {
    let all = [];
    for (const se of seasons) {
      const k = `nba:${id}:${se}`, c = LOGS[k], stale = se === seasons[0] && (!c || Date.now() - c.t > 8 * 36e5);
      let rows = c && !stale ? c.rows : null;
      if (!rows && Date.now() - START > budgetMs()) { (DEBUG.budgetHit = DEBUG.budgetHit || {})[CUR] = true; rows = c ? c.rows : []; }
      if (!rows) {
        try {
          const d = await getJson(`https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${id}/gamelog?season=${se}`);
          rows = parseNbaLog(d);
          if (!DEBUG.nbaLogSample) DEBUG.nbaLogSample = { id, season: se, labels: d.labels, seasonTypes: (d.seasonTypes || []).map((s) => s.displayName), rows: rows.length, first: rows[0] || null };
          LOGS[k] = { t: Date.now(), rows };
          if (++FETCHED % 25 === 0) console.log(`nba: fetched ${FETCHED} game logs, ${Math.round((Date.now() - START) / 1000)}s elapsed`);
        } catch (e) { const L = (DEBUG.logErrors = DEBUG.logErrors || []); if (L.length < 10) L.push(`nba ${id} ${se}: ${e.message}`); rows = c ? c.rows : []; }
      }
      all = all.concat(rows);
      if (all.length >= 20) break;
    }
    return all.sort((a, b) => b.date.localeCompare(a.date));
  })()); return cache.get(id); };
  const drops = { noRoster: [], shortLog: [] };
  const res = await pool(raw, 8, async (r) => { try {
    const e = r.event, ht = find(e.home_team), at = find(e.away_team), n = norm(r.player);
    if (!ht || !at) { drops.noRoster.push(`${r.player} (team?)`); return null; }
    const hid = findPid(rosters[ht.id], n), aid = findPid(rosters[at.id], n), side = hid ? 'home' : aid ? 'away' : null;
    if (!side) { drops.noRoster.push(r.player); return null; }
    const stat = cfg.list[r.mkey][1], rows = await logs(side === 'home' ? hid : aid), g = [];
    for (const x of rows.slice(0, 20)) { const v = nbaVal(x, stat); if (v != null) g.push({ v, opp: x.opp, home: !!x.home, date: md(x.date) }); }
    if (g.length < 5) { drops.shortLog.push(r.player); return null; }
    const mine = side === 'home' ? ht : at, theirs = side === 'home' ? at : ht;
    return assemble('nba', r, g, mine.abbr, theirs.abbr, side === 'home', injMap, mine.full, theirs.full);
  } catch (err) { (DEBUG.nbaErrors = DEBUG.nbaErrors || []).length < 8 && DEBUG.nbaErrors.push(`${r.player}: ${err.message}`); return null; } });
  DEBUG.nbaDropped = { noRoster: [...new Set(drops.noRoster)].slice(0, 15), shortLog: [...new Set(drops.shortLog)].slice(0, 15) };
  return warn('nba', raw, res.filter(Boolean), errors);
}

let NFLD = null;
// nflverse player stats and the schedule, loaded once per build and shared by the props and the game cards
export async function nflData(errors) {
  if (NFLD) return NFLD;
  const now = new Date(), y = now.getFullYear(), s = now.getMonth() >= 8 ? y : y - 1, rows = [];
  for (const yr of [s, s - 1]) {
    let ok = false;
    for (const u of [`stats_player/stats_player_week_${yr}.csv`, `player_stats/player_stats_${yr}.csv`]) {
      try { rows.push(...csv(await getText(`https://github.com/nflverse/nflverse-data/releases/download/${u}`))); ok = true; break; } catch {}
    }
    if (!ok) errors.push(`nfl: could not load ${yr} player stats`);
  }
  const sched = {}; let games = [];
  try { games = csv(await getText('https://raw.githubusercontent.com/nflverse/nfldata/master/data/games.csv')); for (const g of games) { sched[`${g.season}|${g.week}|${g.home_team}`] = { home: true, date: g.gameday }; sched[`${g.season}|${g.week}|${g.away_team}`] = { home: false, date: g.gameday }; } }
  catch { errors.push('nfl: schedule file unavailable, home/away splits disabled'); }
  return (NFLD = { rows, sched, games, season: s });
}

async function nfl(errors) {
  const cfg = MARKETS.nfl, raw = await oddsProps(cfg, 'nfl');
  if (!raw.length) return [];
  const { rows, sched } = await nflData(errors);
  const by = new Map();
  for (const r of rows) { if (r.season_type && r.season_type !== 'REG') continue; const k = norm(r.player_display_name); if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  for (const v of by.values()) v.sort((a, b) => b.season - a.season || b.week - a.week);
  const injMap = await injuries(cfg.espn);
  const drops = { noStats: [], teamMismatch: [], shortLog: [] };
  const nflFind = (n, h, a) => {
    if (by.has(n)) return by.get(n);
    const [f, ...rest] = n.split(' '), l = rest.join(' ');
    const c = [...by].filter(([k, v]) => { const [kf, ...kr] = k.split(' '), tm = ab(v[0].team || v[0].recent_team); return (tm === h || tm === a) && kf[0] === f[0] && lev(kr.join(' '), l) <= 1; });
    return c.length === 1 ? c[0][1] : null;
  };
  const out = raw.map((r) => {
    if (/D\/ST/i.test(r.player)) return null; // team defences are not players
    const e = r.event, h = ab(NFL[e.home_team]), a = ab(NFL[e.away_team]), list = nflFind(norm(r.player), h, a);
    if (!list || !h || !a) { drops.noStats.push(r.player); return null; }
    const t = ab(list[0].team || list[0].recent_team), stat = cfg.list[r.mkey][1];
    if (t !== h && t !== a) { drops.teamMismatch.push(r.player); return null; }
    const tdv = (x) => (x.rushing_tds === undefined || x.receiving_tds === undefined ? null : (+x.rushing_tds || 0) + (+x.receiving_tds || 0));
    const g = list.slice(0, 20).map((x) => { const i = sched[`${x.season}|${x.week}|${x.team || x.recent_team}`]; return { v: stat === 'tds' ? tdv(x) : x[stat] === undefined || x[stat] === '' ? null : +x[stat] || 0, opp: x.opponent_team, home: i ? i.home : null, date: i ? md(i.date) : `W${x.week}` }; });
    if (g.length < 5 || g.some((x) => x.v === null)) { drops.shortLog.push(r.player); return null; }
    const home = t === h;
    return assemble('nfl', r, g, t, home ? a : h, home, injMap, home ? e.home_team : e.away_team, home ? e.away_team : e.home_team);
  }).filter(Boolean);
  DEBUG.nflDropped = { noStats: [...new Set(drops.noStats)].slice(0, 15), teamMismatch: [...new Set(drops.teamMismatch)].slice(0, 15), shortLog: [...new Set(drops.shortLog)].slice(0, 15) };
  return warn('nfl', raw, out, errors);
}

// College football: lines from PropLine, stats from the College Football Data API (free key, CFBD_API_KEY).
// Completed weeks never change, so each week's box scores are cached and only re-fetched when more games have finished.
const CFBD = 'https://api.collegefootballdata.com';
const tz = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(new Date(iso));
let CFB = null;
export let CFB_ROWS = []; // every college player-game row, reused by the TD picks
// Teams, season schedule with scores, betting lines and SP+ ratings from CFBD. Shared by the props and the game cards.
export async function cfbData(errors) {
  if (CFB) return CFB;
  const key = process.env.CFBD_API_KEY;
  if (!key) throw new Error('CFBD_API_KEY is not set (free key from collegefootballdata.com)');
  const H = { Authorization: `Bearer ${key}`, Accept: 'application/json' };
  const now = new Date(), y = now.getFullYear(), season = now.getMonth() >= 7 ? y : y - 1;
  const D = (DEBUG.ncaafApi = { calls: 0, cached: 0 });
  const api = async (path) => { D.calls++; return getJson(`${CFBD}${path}`, H); };
  const fresh = (c, hrs) => c && Date.now() - c.t < hrs * 36e5;
  const pick = (o, ...ks) => { for (const k of ks) if (o && o[k] != null) return o[k]; return undefined; };

  // Teams (names, abbreviations and ESPN logo ids), cached for 30 days
  let tk = `cfb:teams:${season}`, teams = LOGS[tk] && fresh(LOGS[tk], 720) ? LOGS[tk].rows : null;
  if (!teams) { try { teams = (await api(`/teams/fbs?year=${season}`)).map((t) => ({ id: t.id, school: t.school, abbr: t.abbreviation || String(t.school).slice(0, 4).toUpperCase() })); LOGS[tk] = { t: Date.now(), rows: teams }; } catch (e) { teams = LOGS[tk] ? LOGS[tk].rows : []; errors.push(`ncaaf: teams list failed (${e.message})`); } } else D.cached++;
  const bySchool = new Map(teams.map((t) => [norm(t.school), t]));

  // Season schedule with scores, cached for 6 hours
  const sk = `cfb:sched2:${season}`; let sched = LOGS[sk] && fresh(LOGS[sk], 6) ? LOGS[sk].rows : null;
  if (!sched) {
    try {
      const g = await api(`/games?year=${season}&seasonType=regular`);
      if (!DEBUG.ncaafSampleGameKeys) DEBUG.ncaafSampleGameKeys = Object.keys(g[0] || {});
      sched = g.map((x) => ({ id: x.id, week: x.week, start: pick(x, 'startDate', 'start_date'), home: pick(x, 'homeTeam', 'home_team'), away: pick(x, 'awayTeam', 'away_team'), hp: pick(x, 'homePoints', 'home_points') ?? null, ap: pick(x, 'awayPoints', 'away_points') ?? null, neutral: !!pick(x, 'neutralSite', 'neutral_site'), done: !!(pick(x, 'completed') || pick(x, 'homePoints', 'home_points') != null) }));
      LOGS[sk] = { t: Date.now(), rows: sched };
    } catch (e) { sched = LOGS[sk] ? LOGS[sk].rows : []; errors.push(`ncaaf: schedule failed (${e.message})`); }
  } else D.cached++;
  const info = new Map(sched.map((g) => [g.id, g]));

  // Closing-style lines per game (home spread, total) so past games can be graded against the spread, cached 12 hours
  const lk = `cfb:lines:${season}`; let lines = LOGS[lk] && fresh(LOGS[lk], 12) ? LOGS[lk].rows : null;
  if (!lines) {
    try {
      const L = await api(`/lines?year=${season}&seasonType=regular`); lines = {};
      if (!DEBUG.ncaafSampleLine) DEBUG.ncaafSampleLine = L[0] ? { keys: Object.keys(L[0]), line: (L[0].lines || [])[0] || null } : null;
      for (const g of L) {
        const ls = (g.lines || []).filter((l) => l && l.spread != null && !Number.isNaN(Number(l.spread)));
        const l = ls.find((x) => /consensus|draftkings/i.test(x.provider)) || ls[0];
        if (l) lines[g.id] = [Number(l.spread), l.overUnder != null ? Number(l.overUnder) : null];
      }
      LOGS[lk] = { t: Date.now(), rows: lines };
    } catch (e) { lines = LOGS[lk] ? LOGS[lk].rows : {}; errors.push(`ncaaf: betting lines failed (${e.message})`); }
  } else D.cached++;

  // SP+ ratings (CFBD's efficiency model) cached 24 hours; optional
  const pk = `cfb:sp:${season}`; let sp = LOGS[pk] && fresh(LOGS[pk], 24) ? LOGS[pk].rows : null;
  if (!sp) {
    try { sp = {}; for (const r of await api(`/ratings/sp?year=${season}`)) if (r.team) sp[norm(r.team)] = { rating: r.rating, rank: r.ranking, off: r.offense && r.offense.ranking, def: r.defense && r.defense.ranking, offR: r.offense && r.offense.rating, defR: r.defense && r.defense.rating }; LOGS[pk] = { t: Date.now(), rows: sp }; }
    catch (e) { sp = LOGS[pk] ? LOGS[pk].rows : {}; (DEBUG.logErrors = DEBUG.logErrors || []).push(`ncaaf sp+: ${e.message}`); }
  } else D.cached++;
  return (CFB = { season, teams, bySchool, sched, info, lines, sp, api, pick });
}

async function ncaaf(errors) {
  const cfg = MARKETS.ncaaf, raw = await oddsProps(cfg, 'ncaaf');
  if (!raw.length) return [];
  const { season, teams, bySchool, sched, info, api, pick } = await cfbData(errors), D = DEBUG.ncaafApi;

  // Box scores per completed week: one row per player per game
  const weeks = [...new Set(sched.filter((g) => g.done).map((g) => g.week))].sort((a, b) => a - b);
  const players = []; // {name, school, opp, home, date, py, ptd, ry, rtd, rec, rcy, rctd}
  for (const wk of weeks) {
    const done = sched.filter((g) => g.week === wk && g.done).length, ck = `cfb:wk:${season}:${wk}`, c = LOGS[ck];
    let rows = c && c.done >= done ? c.rows : null;
    if (!rows && Date.now() - START > budgetMs()) { rows = c ? c.rows : []; }
    if (!rows) {
      try {
        const data = await api(`/games/players?year=${season}&week=${wk}&seasonType=regular`);
        if (!DEBUG.ncaafSamplePlayers) DEBUG.ncaafSamplePlayers = { games: data.length, firstGameKeys: Object.keys(data[0] || {}), firstTeamKeys: Object.keys((data[0] && data[0].teams && data[0].teams[0]) || {}), categories: ((data[0] && data[0].teams && data[0].teams[0] && data[0].teams[0].categories) || []).map((k) => `${k.name}:${(k.types || []).map((t) => t.name).join('/')}`) };
        rows = [];
        for (const gm of data) {
          const g = info.get(gm.id); if (!g) continue;
          const tms = gm.teams || [], acc = new Map();
          for (const tm of tms) for (const cat of tm.categories || []) for (const ty of cat.types || []) for (const a of ty.athletes || []) {
            const k = `${tm.team}|${pick(a, 'id') ?? a.name}`, o = acc.get(k) || { name: a.name, school: tm.team, opp: tms.find((z) => z !== tm)?.team, home: pick(tm, 'homeAway', 'home_away') === 'home' };
            const v = parseFloat(a.stat); if (!Number.isFinite(v)) { acc.set(k, o); continue; }
            const f = { passing: { YDS: 'py', TD: 'ptd' }, rushing: { YDS: 'ry', TD: 'rtd' }, receiving: { REC: 'rec', YDS: 'rcy', TD: 'rctd' } }[cat.name]?.[ty.name];
            if (f) o[f] = v;
            acc.set(k, o);
          }
          for (const o of acc.values()) rows.push({ ...o, date: tz(g.start) });
        }
        LOGS[ck] = { t: Date.now(), done, rows };
      } catch (e) { rows = c ? c.rows : []; const L = (DEBUG.logErrors = DEBUG.logErrors || []); if (L.length < 10) L.push(`ncaaf week ${wk}: ${e.message}`); }
    } else D.cached++;
    players.push(...rows);
  }
  const by = new Map();
  for (const r of players) { const k = `${norm(r.name)}|${norm(r.school)}`; if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  for (const v of by.values()) v.sort((a, b) => b.date.localeCompare(a.date));
  CFB_ROWS = players;
  DEBUG.ncaafStats = { season, weeksLoaded: weeks.length, playerRows: players.length, players: by.size };

  // PropLine uses full names ("Alabama Crimson Tide"); CFBD uses the school ("Alabama"). Longest school name that prefixes the full name wins.
  const cands = (full) => { const n = norm(full); return [...bySchool].filter(([s]) => n === s || n.startsWith(s + ' ')).map(([, t]) => t); };
  // "Miami RedHawks" is "Miami (OH)" in CFBD, so names alone can fail. The scheduled game (within a day and a half) settles it:
  // both teams matching is best, otherwise one matching team is enough when that team has a single game in the window.
  const pair = (e) => {
    const hs = cands(e.home_team), as = cands(e.away_team), t0 = new Date(e.commence_time).getTime();
    const near = sched.filter((x) => Math.abs(new Date(x.start).getTime() - t0) < 36e5 * 36), has = (l, nm) => l.some((t) => norm(t.school) === norm(nm));
    let g = near.find((x) => has(hs, x.home) && has(as, x.away));
    if (!g) { const m = near.filter((x) => has(hs, x.home) || has(as, x.away)); if (m.length === 1) g = m[0]; }
    const T = (nm) => bySchool.get(norm(nm));
    return g && T(g.home) && T(g.away) ? [T(g.home), T(g.away)] : [school(e.home_team), school(e.away_team)];
  };
  const school = (full) => { const n = norm(full); let best = null; for (const [s, t] of bySchool) if ((n === s || n.startsWith(s + ' ')) && (!best || s.length > best[0].length)) best = [s, t]; return best && best[1]; };
  const abbrOf = (sc) => (bySchool.get(norm(sc)) || { abbr: String(sc).slice(0, 4).toUpperCase() }).abbr;
  const drops = { noTeam: [], noStats: [], shortLog: [] };
  const out = raw.map((r) => {
    const e = r.event, [ht, at] = pair(e);
    if (!ht || !at) { drops.noTeam.push(`${e.away_team} @ ${e.home_team}`); return null; }
    const n = norm(r.player), hl = by.get(`${n}|${norm(ht.school)}`), al = by.get(`${n}|${norm(at.school)}`), list = hl || al;
    if (!list) { drops.noStats.push(r.player); return null; }
    const side = hl ? 'home' : 'away', mine = side === 'home' ? ht : at, theirs = side === 'home' ? at : ht, stat = cfg.list[r.mkey][1];
    const val = (x) => (stat === 'td' ? (x.rtd || 0) + (x.rctd || 0) : x[stat] || 0);
    const g = list.slice(0, 20).map((x) => ({ v: val(x), opp: abbrOf(x.opp), home: x.home, date: md(x.date) }));
    if (g.length < 5) { drops.shortLog.push(r.player); return null; }
    return assemble('ncaaf', r, g, mine.abbr, theirs.abbr, side === 'home', {}, mine.school, theirs.school);
  }).filter(Boolean);
  DEBUG.ncaafDropped = { noTeam: [...new Set(drops.noTeam)].slice(0, 15), noStats: [...new Set(drops.noStats)].slice(0, 15), shortLog: [...new Set(drops.shortLog)].slice(0, 15) };
  const logos = {}; for (const t of teams) logos[t.abbr] = t.id;
  LOGOS.ncaaf = logos;
  return warn('ncaaf', raw, out, errors);
}

export { getJson, getText, csv, norm, md, pool, sleep, LOGS, DEBUG, MARKETS, NFL, ab, lev, GAMELINES, injuries, MLBAPI, NHLAPI, ESPN };
export const resetClock = () => { START = Date.now(); };

export async function build() {
  START = Date.now();
  const out = { updated: new Date().toISOString(), props: [], errors: [], debug: DEBUG, logos: LOGOS };
  for (const [sport, fn] of [['nhl', nhl], ['nfl', nfl], ['mlb', mlb], ['ncaaf', ncaaf], ['nba', nba]].filter(([sp]) => (process.env.SPORTS || 'nhl,nfl,mlb').split(',').map((x) => x.trim()).includes(sp))) {
    START = Date.now(); CUR = sport; // each sport gets its own time budget so one cannot starve the next
    try { out.props.push(...(await fn(out.errors))); } catch (e) { out.errors.push(`${sport}: ${e.message}`); }
  }
  return out;
}
