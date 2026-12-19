import { readFile, mkdir, writeFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishSnapshot } from './publish.mjs';
import { discoverClient, createLcuClient, fetchSgpByQueues } from './lcu.mjs';
import { CardError, accountKey, normalizeRanked, normalizeHistory, normalizeMatchV5History, statistics, validateSnapshot, mergeSnapshots } from './model.mjs';
import { readPlayerConfig } from './settings.mjs';
import { optimizeImage } from './image.mjs';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const dataFile = () => path.join(process.env.LOL_CARD_DATA_DIR || path.join(root, 'data'), 'profile.json');

export async function readSnapshot(file = dataFile()) {
  try { return validateSnapshot(JSON.parse(await readFile(file, 'utf8'))); }
  catch (error) { if (error.code === 'ENOENT') return null; throw new CardError('STORED_DATA_INVALID', '已有展示数据无法读取；文件已保留，请先检查再同步。'); }
}

export async function saveSnapshot(snapshot, file = dataFile()) {
  const validated = validateSnapshot(snapshot);
  await writeSnapshotFile(validated, file);
  return validated;
}

export async function writeSnapshotFile(snapshot, file, original) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    if (original !== undefined && (await readFile(file, 'utf8')) !== original) {
      throw new Error('快照已更新，请重新执行。');
    }
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

export async function fetchProfileIcon(profileIconId, { request = fetch } = {}) {
  if (!Number.isInteger(profileIconId) || profileIconId < 0 || profileIconId > 1_000_000) throw new CardError('PROFILE_ICON_INVALID', '头像编号无效。');
  const { version } = JSON.parse(await readFile(path.join(root, 'assets/source.json'), 'utf8'));
  const response = await request(`https://ddragon.leagueoflegends.com/cdn/${version}/img/profileicon/${profileIconId}.png`, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new CardError('PROFILE_ICON_UNAVAILABLE', `官方头像图片暂不可用（HTTP ${response.status}）。`);
  const png = Buffer.from(await response.arrayBuffer());
  if (png.length > 128 * 1024 || !png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new CardError('PROFILE_ICON_INVALID', '官方头像图片格式或大小无效。');
  return `data:image/png;base64,${png.toString('base64')}`;
}

export async function fetchSkinSplash(backgroundSkinId, catalog = {}, { request = fetch } = {}) {
  if (!Number.isInteger(backgroundSkinId) || backgroundSkinId < 1000) return null;
  const championId = Math.floor(backgroundSkinId / 1000);
  const skinNum = backgroundSkinId % 1000;
  const key = catalog[championId]?.id;
  if (!key) return null;
  const response = await request(`https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${encodeURIComponent(key)}_${skinNum}.jpg`, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) return null;
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 340 * 1024 || bytes[0] !== 255 || bytes[1] !== 216) return null;
  return `data:image/jpeg;base64,${bytes.toString('base64')}`;
}

export async function collectSnapshot({ discover = discoverClient, makeClient = createLcuClient, resolveProfileIcon = fetchProfileIcon, resolveSkinSplash = fetchSkinSplash, fetchSgp = fetchSgpByQueues, now = () => new Date().toISOString(), expectedPlayer } = {}) {
  if (expectedPlayer === undefined) expectedPlayer = await readPlayerConfig();
  const connection = await discover();
  const get = makeClient(connection);
  const summoner = await get('/lol-summoner/v1/current-summoner');
  if (!(summoner.gameName || summoner.displayName) || !summoner.puuid) throw new CardError('PROFILE_INCOMPLETE', '玩家资料还未加载完成，请等待客户端首页出现后再同步。');
  if (expectedPlayer && ((summoner.gameName || summoner.displayName).normalize('NFC') !== expectedPlayer.name.normalize('NFC') || String(summoner.tagLine || '') !== expectedPlayer.tag)) {
    throw new CardError('ACCOUNT_MISMATCH', '当前客户端账号与配置的昵称/标签不一致，本次未保存。');
  }
  const timestamp = now();
  const settled = await Promise.allSettled([
    get('/lol-ranked/v1/current-ranked-stats'),
    get(`/lol-match-history/v1/products/lol/${encodeURIComponent(summoner.puuid)}/matches?begIndex=0&endIndex=19`),
    get('/riotclient/region-locale'),
    get('/lol-league-session/v1/league-session-token'),
    get('/lol-summoner/v1/current-summoner/summoner-profile'),
    Number.isInteger(summoner.summonerId) && summoner.summonerId > 0
      ? get(`/lol-champions/v1/inventories/${summoner.summonerId}/skins-minimal`)
      : Promise.resolve(null)
  ]);
  const value = i => settled[i].status === 'fulfilled' ? settled[i].value : null;
  let catalog = {};
  try { catalog = JSON.parse(await readFile(path.join(root, 'assets/champions.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw new CardError('CATALOG_INVALID', '本地英雄资料文件无效，请运行 pnpm assets 更新。'); }
  const region = connection.region || value(2)?.region || '国服';
  let sgpGames = null;
  if (typeof value(3) === 'string' && value(3)) {
    try { sgpGames = await fetchSgp(region, summoner.puuid, value(3), { perQueue: 20 }); }
    catch { sgpGames = null; }
  }
  const history = sgpGames?.length
    ? normalizeMatchV5History(sgpGames, summoner.puuid, catalog, timestamp)
    : normalizeHistory(value(1), summoner, catalog, timestamp);
  const top = statistics(history.games).champions;
  const profileIconId = Number.isInteger(summoner.profileIconId) && summoner.profileIconId >= 0 ? summoner.profileIconId : null;
  const rawBgSkin = value(4)?.backgroundSkinId;
  const backgroundSkinId = Number.isInteger(rawBgSkin) && rawBgSkin >= 1000 ? rawBgSkin : null;
  const bgChampionId = backgroundSkinId ? Math.floor(backgroundSkinId / 1000) : null;
  let profileIconSource = 'client';
  const bgTask = backgroundSkinId
    ? get(`/lol-game-data/assets/v1/champion-splashes/${bgChampionId}/${backgroundSkinId}.jpg`, true)
        .catch(() => resolveSkinSplash(backgroundSkinId, catalog).catch(() => null))
    : Promise.resolve(null);
  const assetTasks = [
    profileIconId === null ? Promise.resolve(null) : get(`/lol-game-data/assets/v1/profile-icons/${profileIconId}.jpg`, true).catch(() => { profileIconSource = 'data-dragon'; return resolveProfileIcon(profileIconId); }),
    bgTask,
    ...top.map(c => get(`/lol-game-data/assets/v1/champion-icons/${c.id}.png`, true))
  ];
  const icons = await Promise.allSettled(assetTasks);
  const icon = i => icons[i].status === 'fulfilled' ? icons[i].value : null;
  const [profileIcon, backgroundArt] = await Promise.all([
    optimizeImage(icon(0), 'profileIcon'), optimizeImage(icon(1), 'backgroundArt')
  ]);
  const rawSkins = value(5);
  const ownedSkins = Array.isArray(rawSkins)
    ? rawSkins
        .filter(s => s?.ownership?.owned && !s.isBase && Number.isInteger(s.id) && s.id >= 1000 && Number.isInteger(s.championId))
        .map(s => ({ id: s.id, championId: s.championId, name: s.name || `${catalog[s.championId]?.title || '英雄'} #${s.id % 1000}` }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    : [];
  return validateSnapshot({
    version: 1, accountKey: accountKey(summoner, region), syncedAt: timestamp,
    profile: { name: summoner.gameName || summoner.displayName, tag: summoner.tagLine || '', level: summoner.summonerLevel, region, profileIconId, backgroundSkinId },
    ranked: normalizeRanked(value(0), timestamp), history, ownedSkins,
    assets: { profileIcon, profileIconSource: profileIcon ? profileIconSource : null, backgroundArt, champions: Object.fromEntries(top.map((c, i) => [c.id, icon(i + 2)])) }
  });
}

async function main() {
  const probe = process.argv.includes('--probe');
  const incoming = await collectSnapshot();
  const merged = mergeSnapshots(await readSnapshot(), incoming);
  if (!probe) await saveSnapshot(merged);
  const stats = statistics(merged.history.games);
  const byQueue = {
    solo: merged.history.games.filter(g => g.queueId === 420).length,
    flex: merged.history.games.filter(g => g.queueId === 440).length,
    hextech: merged.history.games.filter(g => g.queueId === 2400).length,
    aram: merged.history.games.filter(g => g.queueId === 450).length
  };
  console.log(JSON.stringify({ ok: true, saved: !probe, profile: '已读取', avatar: merged.assets.profileIcon ? 'ready' : 'unavailable', backgroundArt: merged.assets.backgroundArt ? 'ready' : 'preset', ownedSkins: merged.ownedSkins.length, ranked: merged.ranked.status, history: merged.history.status, validGames: stats.count, byQueue, excludedGames: merged.history.excluded, syncedAt: merged.syncedAt }, null, 2));
  if (!probe) {
    const targets = await publishSnapshot(merged);
    if (targets.length) console.log(JSON.stringify({ targets }, null, 2));
    if (targets.some(target => !target.ok)) process.exitCode = 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(JSON.stringify({ ok: false, code: error instanceof CardError ? error.code : 'SYNC_FAILED', message: error instanceof CardError ? error.message : '同步未完成，已有数据保持原样。' }));
    process.exitCode = 1;
  });
}
