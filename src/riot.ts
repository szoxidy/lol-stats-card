// @ts-nocheck
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CardError, accountKey, normalizeRanked, normalizeMatchV5History, validateSnapshot, mergeSnapshots } from './model.ts';
import { fetchProfileIcon, readSnapshot, saveSnapshot, root } from './collector.ts';
import { publishSnapshot } from './publish.ts';
import { readPlayerConfig } from './settings.ts';
import { optimizeImage } from './image.ts';

export const RIOT_ROUTING = {
  KR: 'asia', JP1: 'asia',
  NA1: 'americas', BR1: 'americas', LA1: 'americas', LA2: 'americas',
  EUW1: 'europe', EUN1: 'europe', TR1: 'europe', RU: 'europe',
  TW2: 'sea', SG2: 'sea', VN2: 'sea', TH2: 'sea', PH2: 'sea', OC1: 'sea'
};

export function isRiotRegion(region) {
  return Object.hasOwn(RIOT_ROUTING, String(region || '').toUpperCase());
}

export async function collectRiotSnapshot({
  player,
  apiKey = process.env.RIOT_API_KEY,
  count = 20,
  request = fetch,
  resolveProfileIcon = fetchProfileIcon,
  now = () => new Date().toISOString()
} = {}) {
  if (!player) player = await readPlayerConfig();
  const platform = String(player?.region || '').toUpperCase();
  const regional = RIOT_ROUTING[platform];
  if (!regional) throw new CardError('RIOT_REGION_UNSUPPORTED', '当前大区不在 Riot 官方 API 覆盖范围内（大陆国服请使用本机静默同步器）。');
  if (!apiKey) throw new CardError('RIOT_API_KEY_MISSING', '未配置 RIOT_API_KEY 环境变量。');
  if (!player.name || !player.tag) throw new CardError('PLAYER_CONFIG_INCOMPLETE', '请先在 config/player.json 中填写昵称和标签。');

  const getJson = async url => {
    const res = await request(url, { headers: { 'X-Riot-Token': apiKey, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(12000) });
    if (res.status === 401 || res.status === 403) throw new CardError('RIOT_API_UNAUTHORIZED', 'Riot API Key 无效或已过期。');
    if (res.status === 429) throw new CardError('RIOT_RATE_LIMITED', 'Riot API 触发限流，稍后将自动重试。');
    if (!res.ok) throw new CardError('RIOT_API_FAILED', `Riot API 请求失败（HTTP ${res.status}）。`);
    return res.json();
  };

  const account = await getJson(`https://${regional}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(player.name)}/${encodeURIComponent(player.tag)}`);
  const summoner = await getJson(`https://${platform.toLowerCase()}.api.riotgames.com/lol/summoner/v4/summoners/by-puuid/${encodeURIComponent(account.puuid)}`);
  const timestamp = now();

  const perQueue = Math.min(20, Math.max(1, count));
  const idsBase = `https://${regional}.api.riotgames.com/lol/match/v5/matches/by-puuid/${encodeURIComponent(account.puuid)}/ids`;
  const [rankedRes, soloIdsRes, flexIdsRes, generalIdsRes] = await Promise.allSettled([
    getJson(`https://${platform.toLowerCase()}.api.riotgames.com/lol/league/v4/entries/by-puuid/${encodeURIComponent(account.puuid)}`),
    getJson(`${idsBase}?queue=420&start=0&count=${perQueue}`),
    getJson(`${idsBase}?queue=440&start=0&count=${perQueue}`),
    getJson(`${idsBase}?start=0&count=${perQueue}`)
  ]);

  const isFatalRiotError = err => err instanceof CardError && (err.code === 'RIOT_API_UNAUTHORIZED' || err.code === 'RIOT_RATE_LIMITED');
  for (const res of [rankedRes, soloIdsRes, flexIdsRes, generalIdsRes]) {
    if (res.status === 'rejected' && isFatalRiotError(res.reason)) throw res.reason;
  }

  const seenIds = new Set();
  for (const res of [soloIdsRes, flexIdsRes, generalIdsRes]) {
    if (res.status === 'fulfilled' && Array.isArray(res.value)) {
      for (const id of res.value) seenIds.add(id);
    }
  }
  const matchIds = seenIds.size ? [...seenIds] : null;
  let matches = null;
  if (matchIds) {
    // 限制并发以贴合 Riot 20 req/s 突发配额；遇到鉴权或限流错误直接中止，不写入残缺战绩。
    const concurrency = 5;
    const collected = [];
    let cursor = 0;
    let fatalError = null;
    const worker = async () => {
      while (cursor < matchIds.length && !fatalError) {
        const id = matchIds[cursor++];
        try {
          collected.push(await getJson(`https://${regional}.api.riotgames.com/lol/match/v5/matches/${encodeURIComponent(id)}`));
        } catch (error) {
          if (isFatalRiotError(error)) { fatalError = error; return; }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, matchIds.length) }, worker));
    if (fatalError) throw fatalError;
    matches = collected;
  }

  let catalog = {};
  try { catalog = JSON.parse(await readFile(path.join(root, 'assets/champions.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw new CardError('CATALOG_INVALID', '本地英雄资料文件无效。'); }

  const profileIconId = Number.isInteger(summoner.profileIconId) ? summoner.profileIconId : null;
  let profileIcon = null;
  if (profileIconId !== null) {
    try { profileIcon = await optimizeImage(await resolveProfileIcon(profileIconId), 'profileIcon'); }
    catch { profileIcon = null; }
  }

  const rankedRaw = rankedRes.status === 'fulfilled' && Array.isArray(rankedRes.value) ? { queues: rankedRes.value } : null;
  return validateSnapshot({
    version: 1,
    accountKey: accountKey({ puuid: account.puuid }, platform),
    syncedAt: timestamp,
    profile: { name: account.gameName || player.name, tag: account.tagLine || player.tag, level: summoner.summonerLevel, region: platform, profileIconId },
    ranked: normalizeRanked(rankedRaw, timestamp),
    history: normalizeMatchV5History(matches, account.puuid, catalog, timestamp),
    assets: { profileIcon, profileIconSource: profileIcon ? 'data-dragon' : null, champions: {} }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  collectRiotSnapshot()
    .then(async incoming => {
      const merged = mergeSnapshots(await readSnapshot(), incoming);
      await saveSnapshot(merged);
      const targets = await publishSnapshot(merged);
      console.log(JSON.stringify({ ok: true, source: 'riot-api', games: merged.history.games.length, syncedAt: merged.syncedAt, targets }, null, 2));
    })
    .catch(error => {
      console.error(JSON.stringify({ ok: false, code: error instanceof CardError ? error.code : 'RIOT_SYNC_FAILED', message: error instanceof CardError ? error.message : 'Riot API 同步未完成。' }));
      process.exitCode = 1;
    });
}




