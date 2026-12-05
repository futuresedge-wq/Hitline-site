import { writeFileSync } from 'node:fs';
import { build, loadCache, saveCache } from './build.mjs';
import { buildGames } from './games.mjs';
import { buildTds } from './tds.mjs';
import { loadPrev, update, saveHistory } from './history.mjs';

const CACHE = '.cache/nhl-logs.json';
loadCache(CACHE);

const data = await build();
// Game lines and matchup cards. A failure here must never stop the props from publishing.
try { data.games = await buildGames(data.errors); console.log(`Built ${data.games.length} games`); }
catch (e) { data.games = []; data.errors.push(`games: ${e.message}`); console.error('Games step failed:', e.message); }
// Touchdown picks (NFL and college). Optional, like the games step.
try { data.tds = await buildTds(data.props, data.games, data.errors); console.log(`Built ${data.tds.length} TD picks`); }
catch (e) { data.tds = []; data.errors.push(`td picks: ${e.message}`); console.error('TD picks failed:', e.message); }
saveCache(CACHE);
if (!data.props.length) console.error('No props built.', JSON.stringify(data.errors), JSON.stringify(data.debug));
writeFileSync('public/props.json', JSON.stringify(data));
writeFileSync('public/debug.json', JSON.stringify({ updated: data.updated, errors: data.errors, debug: data.debug }, null, 2));
console.log(`Built ${data.props.length} props`);

// Track record: log today's top picks and grade finished games. A failure here must never stop the deploy.
try {
  const prev = await loadPrev(process.env.HISTORY_URL, '.cache/history.json');
  const hist = update(prev, data.props, new Date());
  saveHistory(hist, 'public/history.json', '.cache/history.json');
  console.log(`History: ${hist.picks.length} picks (+${hist._added} logged, ${hist._graded} graded, ${hist._voided} voided)`);
} catch (e) {
  console.error('History step failed:', e.message);
}
