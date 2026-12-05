// TD picks: a touchdown model for every player with an anytime-TD line (NFL and college football).
//
// For each player we estimate expected touchdowns this game (lambda) from his role, not just his recent TD count:
//   rushing TDs   = team rush TDs per game x his share of them (blend of carry share and his share of the team's rush TDs)
//   receiving TDs = team receiving TDs per game x his share of them (blend of target share and his share of receiving TDs)
// Team TDs are scaled by the team's implied points for this game (from the spread and total) against its season scoring,
// and by how many rushing / receiving TDs the opponent allows. When a teammate at his position is ruled out, that
// teammate's recent carries and targets are shared out among the players left, in proportion to their roles.
// A small weight goes to his own recent TD rate. Chance of at least one TD = 1 - e^(-lambda).
import { nflData, injuries, norm, NFL, ab, lev, DEBUG, CFB_ROWS } from './build.mjs';

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const pct = (x) => `${Math.round(x * 100)}%`;
const f1 = (x) => (Math.round(x * 10) / 10).toFixed(1);
const implied = (o) => (o < 0 ? -o / (-o + 100) : 100 / (o + 100));
const shrink = (x, n, prior, k) => (x * n + prior * k) / (n + k); // pull small samples toward a prior

// Implied points for each team from the game's spread (home line) and total
function teamTotals(games, sport) {
  const m = new Map();
  for (const g of games || []) {
    if (g.sport !== sport || !g.total || g.total.line == null) continue;
    const sp = g.spread && g.spread.line != null ? g.spread.line : 0;
    const k = (a, b) => `${a}|${b}`;
    m.set(k(g.homeAbbr, g.awayAbbr), g.total.line / 2 - sp / 2);
    m.set(k(g.awayAbbr, g.homeAbbr), g.total.line / 2 + sp / 2);
  }
  return m;
}

/* ---------------- NFL ---------------- */
async function nflTds(props, games, errors) {
  const { rows, games: sch, season } = await nflData(errors);
  const cur = rows.filter((r) => +r.season === season && (!r.season_type || r.season_type === 'REG'));
  if (!cur.length) return [];
  const team = (r) => ab(r.team || r.recent_team), num = (x) => +x || 0;

  // Team-week totals and what each defence allowed
  const tw = new Map(), allowed = new Map(), weeksOf = new Map();
  for (const r of cur) {
    const t = team(r), k = `${t}|${r.week}`, o = tw.get(k) || { car: 0, tgt: 0, rtd: 0, ctd: 0 };
    o.car += num(r.carries); o.tgt += num(r.targets); o.rtd += num(r.rushing_tds); o.ctd += num(r.receiving_tds); tw.set(k, o);
    const op = ab(r.opponent_team), a = allowed.get(`${op}|${r.week}`) || { rtd: 0, ctd: 0 };
    a.rtd += num(r.rushing_tds); a.ctd += num(r.receiving_tds); allowed.set(`${op}|${r.week}`, a);
    if (!weeksOf.has(t)) weeksOf.set(t, new Set()); weeksOf.get(t).add(+r.week);
  }
  const teamSeason = new Map(), oppSeason = new Map();
  for (const [k, o] of tw) { const t = k.split('|')[0], s = teamSeason.get(t) || { g: 0, rtd: 0, ctd: 0 }; s.g++; s.rtd += o.rtd; s.ctd += o.ctd; teamSeason.set(t, s); }
  for (const [k, o] of allowed) { const t = k.split('|')[0], s = oppSeason.get(t) || { g: 0, rtd: 0, ctd: 0 }; s.g++; s.rtd += o.rtd; s.ctd += o.ctd; oppSeason.set(t, s); }
  const lg = [...teamSeason.values()].reduce((a, s) => ({ g: a.g + s.g, rtd: a.rtd + s.rtd, ctd: a.ctd + s.ctd }), { g: 0, rtd: 0, ctd: 0 });
  const lgR = lg.g ? lg.rtd / lg.g : 0.9, lgC = lg.g ? lg.ctd / lg.g : 1.4;

  // Points per game this season from the schedule file
  const ppg = new Map();
  for (const g of sch) {
    if (+g.season !== season || g.game_type !== 'REG' || g.home_score === '' || g.home_score == null) continue;
    for (const [t, p] of [[ab(g.home_team), +g.home_score], [ab(g.away_team), +g.away_score]]) { const o = ppg.get(t) || { g: 0, p: 0 }; o.g++; o.p += p; ppg.set(t, o); }
  }

  // Each player's role: shares over his last 6 games with his team, TD shares over the season
  const players = new Map(); // `${team}|${name}` -> {...}
  for (const r of cur) { const k = `${team(r)}|${norm(r.player_display_name)}`; if (!players.has(k)) players.set(k, []); players.get(k).push(r); }
  const role = new Map();
  for (const [k, list] of players) {
    const t = k.split('|')[0]; list.sort((a, b) => b.week - a.week);
    const rec = list.slice(0, 6), sumT = (arr, f) => arr.reduce((s, r) => s + num(tw.get(`${t}|${r.week}`)?.[f]), 0), sumP = (arr, f) => arr.reduce((s, r) => s + num(r[f]), 0);
    const tS = teamSeason.get(t) || { rtd: 0, ctd: 0 };
    const lastWeeks = [...(weeksOf.get(t) || [])].sort((a, b) => b - a).slice(0, 3);
    role.set(k, {
      name: list[0].player_display_name, pos: list[0].position || list[0].position_group || '', team: t,
      g: list.length, active: list.some((r) => lastWeeks.includes(+r.week)),
      carS: sumT(rec, 'car') ? sumP(rec, 'carries') / sumT(rec, 'car') : 0,
      tgtS: sumT(rec, 'tgt') ? sumP(rec, 'targets') / sumT(rec, 'tgt') : 0,
      rtdS: tS.rtd ? sumP(list, 'rushing_tds') / tS.rtd : 0, rtd: sumP(list, 'rushing_tds'), teamRtd: tS.rtd,
      ctdS: tS.ctd ? sumP(list, 'receiving_tds') / tS.ctd : 0, ctd: sumP(list, 'receiving_tds'), teamCtd: tS.ctd,
      tdg: (sumP(list, 'rushing_tds') + sumP(list, 'receiving_tds')) / list.length,
      last8: list.slice(0, 8).filter((r) => num(r.rushing_tds) + num(r.receiving_tds) > 0).length, n8: Math.min(8, list.length),
    });
  }

  const injMap = await injuries('football/nfl'), full = Object.fromEntries(Object.entries(NFL).map(([n, a]) => [ab(a), n]));
  const outOf = (t) => (injMap[norm(full[t] || '')] || []).filter((x) => /out|doubtful|injured reserve/i.test(x.status));
  const selfStatus = (t, name) => (injMap[norm(full[t] || '')] || []).find((x) => x.name === name);
  const tot = teamTotals(games, 'nfl');
  const grp = (pos) => (/RB|FB/.test(pos) ? 'RB' : /WR|TE/.test(pos) ? 'REC' : /QB/.test(pos) ? 'QB' : 'OTHER');

  // Work freed up by injured teammates, shared out to the players left
  const boostCache = new Map();
  const boosts = (t) => {
    if (boostCache.has(t)) return boostCache.get(t);
    const mates = [...role.values()].filter((r) => r.team === t), outNames = new Set(outOf(t).map((x) => x.name));
    const gone = mates.filter((r) => outNames.has(norm(r.name)) && r.active && (r.carS > 0.08 || r.tgtS > 0.08));
    const left = mates.filter((r) => !outNames.has(norm(r.name)) && r.active);
    const res = new Map();
    for (const g of gone) {
      const carryTo = left.filter((r) => grp(r.pos) === 'RB'), tgtTo = left.filter((r) => grp(r.pos) === grp(g.pos) || (grp(g.pos) === 'RB' && grp(r.pos) === 'RB'));
      const sC = carryTo.reduce((s, r) => s + r.carS, 0), sT = tgtTo.reduce((s, r) => s + r.tgtS, 0);
      for (const r of left) {
        const o = res.get(norm(r.name)) || { car: 0, tgt: 0, from: [] };
        const dc = grp(g.pos) === 'RB' && sC && carryTo.includes(r) ? g.carS * 0.85 * (r.carS / sC) : 0;
        const dt = sT && tgtTo.includes(r) ? g.tgtS * 0.8 * (r.tgtS / sT) : 0;
        if (dc + dt > 0.01) { o.car += dc; o.tgt += dt; o.from.push(g.name); res.set(norm(r.name), o); }
      }
    }
    boostCache.set(t, res); return res;
  };

  const out = [];
  for (const p of props.filter((x) => x.sport === 'nfl' && x.id.endsWith('-player_anytime_td'))) {
    const n = norm(p.player);
    let r = role.get(`${p.team}|${n}`);
    if (!r) { const [f, ...rest] = n.split(' '), l = rest.join(' '); const c = [...role].filter(([k]) => { const [t, nm] = k.split('|'); if (t !== p.team) return false; const [rf, ...rr] = nm.split(' '); return rf[0] === f[0] && lev(rr.join(' '), l) <= 1; }); if (c.length === 1) r = c[0][1]; }
    if (!r || r.g < 2) continue;
    const t = p.team, o = p.opp, ts = teamSeason.get(t), os = oppSeason.get(o) || { g: 0, rtd: 0, ctd: 0 };
    if (!ts || !ts.g) continue;
    const why = [];
    // Team TDs expected this game
    const pts = ppg.get(t), avgPts = pts && pts.g ? pts.p / pts.g : 22, impl = tot.get(`${t}|${o}`);
    const sc = impl ? clamp(shrink(impl / avgPts, 3, 1, 1), 0.7, 1.4) : 1;
    const oR = clamp(shrink(os.g ? os.rtd / os.g / lgR : 1, os.g, 1, 4), 0.7, 1.35), oC = clamp(shrink(os.g ? os.ctd / os.g / lgC : 1, os.g, 1, 4), 0.7, 1.35);
    const teamR = shrink(ts.rtd / ts.g, ts.g, lgR, 3) * clamp(sc * oR, 0.6, 1.5), teamC = shrink(ts.ctd / ts.g, ts.g, lgC, 3) * clamp(sc * oC, 0.6, 1.5); // the two adjustments together are capped
    // His share of them
    const b = boosts(t).get(n) || { car: 0, tgt: 0, from: [] };
    const carS = r.carS + b.car, tgtS = r.tgtS + b.tgt;
    const rShare = 0.55 * carS + 0.45 * shrink(r.rtdS, r.teamRtd, carS, 4);
    const cShare = 0.6 * tgtS + 0.4 * shrink(r.ctdS, r.teamCtd, tgtS, 5);
    let lam = teamR * rShare + teamC * cShare;
    lam = 0.85 * lam + 0.15 * shrink(r.tdg, r.g, lam, 4);
    const me = selfStatus(t, n);
    if (me && /questionable/i.test(me.status)) { lam *= 0.85; why.push(`He is listed questionable${me.detail ? ` (${me.detail})` : ''}, so the chance is trimmed.`); }
    if (me && /out|doubtful/i.test(me.status)) continue;
    const prob = 1 - Math.exp(-lam);

    // Reasons, most important first
    if (b.from.length) {
      const up = [b.car >= 0.03 ? `carries should rise from ${pct(r.carS)} to about ${pct(carS)}` : '', b.tgt >= 0.03 ? `targets from ${pct(r.tgtS)} to about ${pct(tgtS)}` : ''].filter(Boolean).join(', and his ');
      why.unshift(`${[...new Set(b.from)].join(' and ')} ${b.from.length > 1 ? 'are' : 'is'} out${up ? `. His share of team ${up}.` : ', so a little more work should come his way.'}`);
    }
    if (r.carS >= 0.25) why.push(`Lead back: ${pct(r.carS)} of team carries lately.`);
    else if (r.carS >= 0.1) why.push(`Gets ${pct(r.carS)} of team carries.`);
    if (r.tgtS >= 0.18) why.push(`Top target: ${pct(r.tgtS)} of team targets lately.`);
    else if (r.tgtS >= 0.1) why.push(`Gets ${pct(r.tgtS)} of team targets.`);
    if (r.teamRtd >= 3 && r.rtdS >= 0.4) why.push(`Scored ${r.rtd} of the team's ${r.teamRtd} rushing TDs, a sign he gets the goal-line work.`);
    if (r.teamCtd >= 3 && r.ctdS >= 0.3) why.push(`Caught ${r.ctd} of the team's ${r.teamCtd} receiving TDs.`);
    if (impl) why.push(impl >= avgPts + 2.5 ? `${t} is expected to score ${f1(impl)} points, above its ${f1(avgPts)} average.` : impl <= avgPts - 2.5 ? `${t} is expected to score only ${f1(impl)} points, below its ${f1(avgPts)} average.` : `${t} is expected to score ${f1(impl)} points.`);
    if (oR >= 1.12 && rShare > 0.15) why.push(`${o} allows ${f1(os.rtd / os.g)} rushing TDs a game, more than most.`);
    if (oC >= 1.12 && cShare > 0.12) why.push(`${o} allows ${f1(os.ctd / os.g)} receiving TDs a game, more than most.`);
    if (oR <= 0.85 && oC <= 0.85) why.push(`${o} has been tough to score on.`);
    why.push(`Scored in ${r.last8} of his last ${r.n8} games.`);

    const imp = implied(p.odds);
    out.push({ id: p.id, sport: 'nfl', player: p.player, team: t, opp: o, home: p.home, start: p.start, pos: r.pos, odds: p.odds,
      books: p.books.filter((x) => x.line === p.line).map((x) => ({ book: x.book, odds: x.odds, link: x.link })),
      prob: Math.round(prob * 1000) / 10, imp: Math.round(imp * 1000) / 10, xtd: Math.round(lam * 100) / 100,
      carS: Math.round(carS * 100), tgtS: Math.round(tgtS * 100), teamPts: impl ? Math.round(impl * 10) / 10 : null, boost: b.from.length ? [...new Set(b.from)] : [], why: why.slice(0, 6) });
  }
  return out;
}

/* ---------------- College football ---------------- */
// College has no reliable injury feed or carries in our data, so the role comes from yardage and TD shares.
function cfbTds(props, games) {
  const CFBROWS = CFB_ROWS;
  if (!CFBROWS || !CFBROWS.length) return [];
  const tm = new Map(), allowed = new Map(), pl = new Map();
  for (const r of CFBROWS) {
    const gk = `${norm(r.school)}|${r.date}`, o = tm.get(gk) || { ry: 0, rcy: 0, rtd: 0, rctd: 0 };
    o.ry += r.ry || 0; o.rcy += r.rcy || 0; o.rtd += r.rtd || 0; o.rctd += r.rctd || 0; tm.set(gk, o);
    const ak = `${norm(r.opp || '')}|${r.date}`, a = allowed.get(ak) || { td: 0 }; a.td += (r.rtd || 0) + (r.rctd || 0); allowed.set(ak, a);
    const pk = `${norm(r.school)}|${norm(r.name)}`; if (!pl.has(pk)) pl.set(pk, []); pl.get(pk).push(r);
  }
  const season = (map) => { const s = new Map(); for (const [k, o] of map) { const t = k.split('|')[0], x = s.get(t) || { g: 0 }; x.g++; for (const f in o) x[f] = (x[f] || 0) + o[f]; s.set(t, x); } return s; };
  const TS = season(tm), OS = season(allowed);
  const lgTd = [...TS.values()].reduce((a, s) => a + (s.rtd + s.rctd) / s.g, 0) / Math.max(1, TS.size);
  const tot = teamTotals(games, 'ncaaf'), out = [];
  for (const p of props.filter((x) => x.sport === 'ncaaf' && x.id.endsWith('-player_anytime_td'))) {
    const g = (games || []).find((x) => x.sport === 'ncaaf' && [x.homeAbbr, x.awayAbbr].includes(p.team) && Math.abs(new Date(x.start) - new Date(p.start)) < 6 * 36e5);
    const school = g && g.matchup ? (g.homeAbbr === p.team ? g.matchup.home && g.matchup.home.name : g.matchup.away && g.matchup.away.name) : null;
    let list = null, sk = null;
    for (const [k, v] of pl) { const [s, nm] = k.split('|'); if (nm === norm(p.player) && (!school || s === norm(school))) { list = v; sk = s; break; } }
    if (!list || list.length < 3) continue;
    list.sort((a, b) => b.date.localeCompare(a.date));
    const ts = TS.get(sk); if (!ts) continue;
    const recent = list.slice(0, 6), dates = new Set(recent.map((r) => r.date)), tr = [...tm].filter(([k]) => k.startsWith(sk + '|') && dates.has(k.split('|')[1])).map(([, o]) => o);
    const sum = (a, f) => a.reduce((s, r) => s + (r[f] || 0), 0);
    const ryS = sum(tr, 'ry') > 0 ? Math.max(0, sum(recent, 'ry')) / sum(tr, 'ry') : 0, rcyS = sum(tr, 'rcy') > 0 ? sum(recent, 'rcy') / sum(tr, 'rcy') : 0;
    const rtdS = ts.rtd ? sum(list, 'rtd') / ts.rtd : 0, ctdS = ts.rctd ? sum(list, 'rctd') / ts.rctd : 0;
    const os = OS.get(norm(g && g.matchup ? (g.homeAbbr === p.team ? g.matchup.away?.name : g.matchup.home?.name) || '' : '')) || null;
    const impl = tot.get(`${p.team}|${p.opp}`);
    const teamTdPg = (ts.rtd + ts.rctd) / ts.g;
    const sc = impl ? clamp(shrink(impl / 7 / Math.max(1.5, teamTdPg * 1.05), 2, 1, 1), 0.65, 1.5) : 1; // ~7 points a TD
    const oF = os && os.g ? clamp(shrink(os.td / os.g / lgTd, os.g, 1, 4), 0.7, 1.35) : 1;
    const rShare = 0.5 * ryS + 0.5 * shrink(rtdS, ts.rtd, ryS, 4), cShare = 0.5 * rcyS + 0.5 * shrink(ctdS, ts.rctd, rcyS, 4);
    let lam = ((ts.rtd / ts.g) * rShare + (ts.rctd / ts.g) * cShare) * clamp(sc * oF, 0.6, 1.5);
    const tdg = (sum(list, 'rtd') + sum(list, 'rctd')) / list.length;
    lam = 0.8 * lam + 0.2 * shrink(tdg, list.length, lam, 3);
    const prob = 1 - Math.exp(-lam), why = [];
    if (ryS >= 0.3) why.push(`Lead runner: ${pct(ryS)} of team rushing yards lately.`); else if (ryS >= 0.12) why.push(`Gets ${pct(ryS)} of team rushing yards.`);
    if (rcyS >= 0.2) why.push(`Top receiver: ${pct(rcyS)} of team receiving yards lately.`); else if (rcyS >= 0.1) why.push(`Gets ${pct(rcyS)} of team receiving yards.`);
    if (ts.rtd >= 4 && rtdS >= 0.35) why.push(`Scored ${sum(list, 'rtd')} of the team's ${ts.rtd} rushing TDs, a sign he gets the goal-line work.`);
    if (ts.rctd >= 4 && ctdS >= 0.25) why.push(`Caught ${sum(list, 'rctd')} of the team's ${ts.rctd} receiving TDs.`);
    if (impl) why.push(`${p.team} is expected to score ${f1(impl)} points.`);
    if (oF >= 1.12) why.push(`${p.opp} gives up ${f1(os.td / os.g)} offensive TDs a game, more than most.`);
    if (oF <= 0.85) why.push(`${p.opp} has been tough to score on.`);
    const n8 = Math.min(8, list.length), h8 = list.slice(0, 8).filter((r) => (r.rtd || 0) + (r.rctd || 0) > 0).length;
    why.push(`Scored in ${h8} of his last ${n8} games.`);
    const imp = implied(p.odds);
    out.push({ id: p.id, sport: 'ncaaf', player: p.player, team: p.team, opp: p.opp, home: p.home, start: p.start, pos: '', odds: p.odds,
      books: p.books.filter((x) => x.line === p.line).map((x) => ({ book: x.book, odds: x.odds, link: x.link })),
      prob: Math.round(prob * 1000) / 10, imp: Math.round(imp * 1000) / 10, xtd: Math.round(lam * 100) / 100,
      carS: null, tgtS: null, teamPts: impl ? Math.round(impl * 10) / 10 : null, boost: [], why: why.slice(0, 6) });
  }
  return out;
}

export async function buildTds(props, games, errors) {
  const out = [];
  try { out.push(...(await nflTds(props, games, errors))); } catch (e) { errors.push(`td picks (nfl): ${e.message}`); }
  try { out.push(...cfbTds(props, games)); } catch (e) { errors.push(`td picks (ncaaf): ${e.message}`); }
  DEBUG.tdPicks = { nfl: out.filter((x) => x.sport === 'nfl').length, ncaaf: out.filter((x) => x.sport === 'ncaaf').length,
    nflTdProps: props.filter((x) => x.sport === 'nfl' && x.id.endsWith('-player_anytime_td')).length };
  return out.sort((a, b) => b.prob - a.prob);
}
