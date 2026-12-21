import { createHash } from 'node:crypto';
import type { ChampionCatalog, Game, HistoryData, OwnedSkin, RankedEntry, RankedData, Snapshot, SnapshotStatus, Summoner } from './types.ts';

type RawObject = Record<string, unknown>;

export class CardError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CardError';
    this.code = code;
  }
}

export const QUEUE_PRESETS = [
  { id: 'all', label: '全部模式', queues: null },
  { id: 'solo', label: '单双排', queues: [420] },
  { id: 'flex', label: '灵活排位', queues: [440] },
  { id: 'ranked', label: '排位模式', queues: [420, 440] },
  { id: 'hextech', label: '海克斯大乱斗', queues: [2400] },
  { id: 'aram', label: '极地大乱斗', queues: [450] },
  { id: 'normal', label: '匹配模式', queues: [400, 430, 490] }
] as const;

const isRecord = (value: unknown): value is RawObject => typeof value === 'object' && value !== null;
const record = (value: unknown): RawObject => isRecord(value) ? value : {};
const records = (value: unknown): RawObject[] => Array.isArray(value) ? value.filter(isRecord) : [];
const integer = (value: unknown, max = 1_000_000): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
const text = (value: unknown, max = 80): string => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) : '';
const iso = (value: unknown): string | null => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const imageData = (value: unknown, maxLength = 180_000): string | null => typeof value === 'string' && value.length <= maxLength && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : null;
const TIERS = new Set(['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER', 'NONE']);
const supportedMode = (mode: unknown, queueId: unknown): boolean => ['CLASSIC', 'ARAM'].includes(String(mode)) || (mode === 'KIWI' && queueId === 2400);

export function selectHistory(games: Game[], queue = 'all') {
  const selected = QUEUE_PRESETS.find(preset => preset.id === queue);
  if (!selected) throw new CardError('QUEUE_INVALID', '不支持的对局模式。');
  const queues = selected.queues as readonly number[] | null;
  return { ...selected, games: queues ? games.filter(game => queues.some(queueId => queueId === (game.queueId ?? -1))) : games };
}

export function accountKey(summoner: Summoner, region: string): string {
  if (!summoner.puuid) throw new CardError('PROFILE_INCOMPLETE', '客户端尚未返回完整玩家资料，请确认已登录。');
  return createHash('sha256').update(`${region}:${summoner.puuid}`).digest('hex');
}

function rankedEntry(entry: unknown): RankedEntry | null {
  const raw = record(entry);
  if (!entry || !TIERS.has(String(raw.tier))) return null;
  const division = text(raw.division || raw.rank, 3);
  return { tier: String(raw.tier), division: ['I', 'II', 'III', 'IV'].includes(division) ? division : '', leaguePoints: integer(raw.leaguePoints) ? raw.leaguePoints : null, wins: integer(raw.wins) ? raw.wins : null, losses: integer(raw.losses) ? raw.losses : null, provisional: raw.isProvisional === true || raw.provisional === true };
}

export function normalizeRanked(raw: unknown, timestamp: string): RankedData {
  const source = record(raw);
  const queues = records(source.queues);
  const queueMap = record(source.queueMap);
  const find = (key: string): unknown => queueMap[key] ?? queues.find(queue => queue.queueType === key);
  const solo = rankedEntry(find('RANKED_SOLO_5x5'));
  const flex = rankedEntry(find('RANKED_FLEX_SR'));
  return { status: solo || flex ? 'ready' : 'unavailable', updatedAt: solo || flex ? timestamp : null, solo, flex };
}

const MAX_GAMES = 120;

function gameDate(value: unknown): number {
  if (typeof value === 'string') return Date.parse(value);
  return typeof value === 'number' ? value : NaN;
}

function createGame(championId: number, championName: string, won: boolean, kills: number, deaths: number, assists: number, duration: number | undefined, queueId: number | null, mode: string, endedAt: string | null, damage?: number, teamDamage?: number, teamKills?: number): Game {
  return { championId, championName, won, kills, deaths, assists, ...(duration === undefined ? {} : { duration }), queueId, mode, endedAt, ...(damage === undefined ? {} : { damage }), ...(teamDamage === undefined ? {} : { teamDamage }), ...(teamKills === undefined ? {} : { teamKills }) };
}

export function normalizeHistory(raw: unknown, summoner: Summoner, champions: ChampionCatalog = {}, timestamp = new Date().toISOString()): HistoryData {
  const source = record(raw);
  const gamesValue = record(source.games).games ?? source.games;
  const rows = Array.isArray(gamesValue) ? gamesValue.filter(isRecord) : null;
  if (!rows) return { status: 'unavailable', updatedAt: null, fetched: 0, excluded: 0, games: [] };
  const games: Game[] = [];
  const seen = new Set<string>();
  let excluded = 0;
  for (const game of rows.slice(0, MAX_GAMES)) {
    const identities = records(game.participantIdentities);
    const identity = identities.find(player => {
      const participant = record(player.player);
      return (summoner.puuid && participant.puuid === summoner.puuid) || (integer(summoner.summonerId) && summoner.summonerId > 0 && participant.summonerId === summoner.summonerId);
    });
    const participantId = identity?.participantId;
    const participant = records(game.participants).find(item => item.participantId === participantId);
    const stats = record(participant?.stats);
    const gameId = String(game.gameId ?? '');
    if (!gameId || seen.has(gameId) || !supportedMode(game.gameMode, game.queueId) || (game.gameType && game.gameType !== 'MATCHED_GAME') || !participant || typeof stats.win !== 'boolean' || !['kills', 'deaths', 'assists'].every(key => integer(stats[key], 1000)) || !integer(participant.championId, 10000) || participant.championId === 0 || !integer(game.gameDuration, 86400) || game.gameDuration === 0 || (game.gameDuration < 300 && stats.gameEndedInEarlySurrender === true)) { excluded++; continue; }
    seen.add(gameId);
    const created = gameDate(game.gameCreationDate) || gameDate(game.gameCreation);
    const ended = new Date(created + Number(game.gameDuration) * 1000);
    const championId = Number(participant.championId);
    const duration = Number(game.gameDuration);
    const participantTeam = participant.teamId;
    const teammates = participantTeam !== undefined ? records(game.participants).filter(item => item.teamId === participantTeam && isRecord(item.stats)) : [];
    const teamKills = teammates.reduce((sum, item) => sum + (integer(record(item.stats).kills, 1000) ? Number(record(item.stats).kills) : 0), 0);
    const teamDamage = teammates.reduce((sum, item) => sum + (integer(record(item.stats).totalDamageDealtToChampions, 500_000) ? Number(record(item.stats).totalDamageDealtToChampions) : 0), 0);
    games.push(createGame(championId, text((champions[championId] as { name?: unknown } | undefined)?.name || `英雄 ${championId}`, 32), stats.win, Number(stats.kills), Number(stats.deaths), Number(stats.assists), duration, integer(game.queueId, 10000) ? Number(game.queueId) : null, String(game.gameMode), Number.isFinite(ended.getTime()) ? ended.toISOString() : null, integer(stats.totalDamageDealtToChampions, 500_000) ? Number(stats.totalDamageDealtToChampions) : undefined, teammates.length >= 2 && integer(teamDamage, 2_500_000) && teamDamage > 0 ? teamDamage : undefined, teammates.length >= 2 && integer(teamKills, 5000) && teamKills > 0 ? teamKills : undefined));
  }
  games.sort((a, b) => (Date.parse(b.endedAt || '') || 0) - (Date.parse(a.endedAt || '') || 0));
  return { status: 'ready', updatedAt: timestamp, fetched: Math.min(rows.length, MAX_GAMES), excluded, games };
}

export function normalizeMatchV5History(rows: unknown, puuid: string, champions: ChampionCatalog = {}, timestamp = new Date().toISOString()): HistoryData {
  if (!Array.isArray(rows)) return { status: 'unavailable', updatedAt: null, fetched: 0, excluded: 0, games: [] };
  const games: Game[] = [];
  const seen = new Set<string>();
  let excluded = 0;
  for (const entry of rows.slice(0, MAX_GAMES).filter(isRecord)) {
    const info = record(entry.json ?? entry.info ?? entry);
    const metadata = record(entry.metadata);
    const gameId = String(info.gameId ?? metadata.matchId ?? '');
    const participant = records(info.participants).find(item => item.puuid === puuid);
    if (!gameId || seen.has(gameId) || !participant || !supportedMode(info.gameMode, info.queueId) || (info.gameType && info.gameType !== 'MATCHED_GAME') || typeof participant.win !== 'boolean' || !['kills', 'deaths', 'assists'].every(key => integer(participant[key], 1000)) || !integer(participant.championId, 10000) || participant.championId === 0 || !integer(info.gameDuration, 86400) || info.gameDuration === 0 || (info.gameDuration < 300 && participant.gameEndedInEarlySurrender === true)) { excluded++; continue; }
    seen.add(gameId);
    const endMs = Number.isFinite(Number(info.gameEndTimestamp)) ? Number(info.gameEndTimestamp) : Number.isFinite(Number(info.gameCreation)) ? Number(info.gameCreation) + Number(info.gameDuration) * 1000 : NaN;
    const teammates = participant.teamId !== undefined ? records(info.participants).filter(item => item.teamId === participant.teamId) : [];
    const teamKills = teammates.reduce((sum, item) => sum + (integer(item.kills, 1000) ? Number(item.kills) : 0), 0);
    const teamDamage = teammates.reduce((sum, item) => sum + (integer(item.totalDamageDealtToChampions, 500_000) ? Number(item.totalDamageDealtToChampions) : 0), 0);
    const championId = Number(participant.championId);
    games.push(createGame(championId, (champions[championId] as { name?: unknown } | undefined)?.name ? text((champions[championId] as { name?: unknown }).name, 32) : `英雄 ${championId}`, participant.win, Number(participant.kills), Number(participant.deaths), Number(participant.assists), Number(info.gameDuration), integer(info.queueId, 10000) ? Number(info.queueId) : null, String(info.gameMode), Number.isFinite(endMs) ? new Date(endMs).toISOString() : null, integer(participant.totalDamageDealtToChampions, 500_000) ? Number(participant.totalDamageDealtToChampions) : undefined, teammates.length >= 2 && integer(teamDamage, 2_500_000) && teamDamage > 0 ? teamDamage : undefined, teammates.length >= 2 && integer(teamKills, 5000) && teamKills > 0 ? teamKills : undefined));
  }
  games.sort((a, b) => (Date.parse(b.endedAt || '') || 0) - (Date.parse(a.endedAt || '') || 0));
  return { status: 'ready', updatedAt: timestamp, fetched: Math.min(rows.length, MAX_GAMES), excluded, games };
}

export function statistics(games: Game[]) {
  if (!games.length) return { count: 0, wins: 0, losses: 0, winRate: null as number | null, kda: null as number | null, average: null as string[] | null, champions: [] as { id: number; name: string; count: number }[] };
  const totals = games.reduce((result, game) => ({ wins: result.wins + Number(game.won), kills: result.kills + game.kills, deaths: result.deaths + game.deaths, assists: result.assists + game.assists }), { wins: 0, kills: 0, deaths: 0, assists: 0 });
  const groups = new Map<number, { id: number; name: string; count: number }>();
  for (const game of games) { const group = groups.get(game.championId) || { id: game.championId, name: game.championName, count: 0 }; group.count++; groups.set(game.championId, group); }
  const average = [totals.kills, totals.deaths, totals.assists].map(value => (value / games.length).toFixed(1));
  return { count: games.length, wins: totals.wins, losses: games.length - totals.wins, winRate: Math.round(totals.wins / games.length * 100), kda: Number(((totals.kills + totals.assists) / Math.max(1, totals.deaths)).toFixed(2)), average, champions: [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 3) };
}

export function radarMetrics(games: Game[]) {
  if (!games.length) return ['胜率', 'KDA', '击杀', '输出', '参团', '生存'].map(label => ({ label, score: 0, text: '—' }));
  const n = games.length;
  const clamp = (value: number) => Math.max(14, Math.min(100, Math.round(value)));
  const stats = statistics(games);
  const avgK = games.reduce((sum, game) => sum + game.kills, 0) / n;
  const avgD = games.reduce((sum, game) => sum + game.deaths, 0) / n;
  const avgA = games.reduce((sum, game) => sum + game.assists, 0) / n;
  const shareGames = games.filter(game => integer(game.damage, 500_000) && integer(game.teamDamage, 2_500_000) && game.teamDamage > 0);
  const dpmGames = games.filter(game => integer(game.damage, 500_000) && integer(game.duration, 86400) && game.duration >= 300);
  const kpGames = games.filter(game => integer(game.teamKills, 5000) && game.teamKills > 0);
  const combat = avgK + avgA;
  const outputAxis = shareGames.length > 0 ? (() => { const average = shareGames.reduce((sum, game) => sum + Math.min(1, (game.damage || 0) / (game.teamDamage || 1)), 0) / shareGames.length; return { label: '输出', score: clamp((average / 0.32) * 100), text: `${Math.round(average * 100)}%` }; })() : dpmGames.length > 0 ? (() => { const average = dpmGames.reduce((sum, game) => sum + (game.damage || 0) / ((game.duration || 1) / 60), 0) / dpmGames.length; return { label: '输出', score: clamp((average / 1000) * 100), text: `${Math.round(average)}/分` }; })() : { label: '参战', score: clamp((combat / 18) * 100), text: combat.toFixed(1) };
  const assistAxis = kpGames.length > 0 ? (() => { const average = kpGames.reduce((sum, game) => sum + Math.min(1, (game.kills + game.assists) / (game.teamKills || 1)), 0) / kpGames.length; return { label: '参团', score: clamp((average / 0.72) * 100), text: `${Math.round(average * 100)}%` }; })() : { label: '助攻', score: clamp((avgA / 11) * 100), text: avgA.toFixed(1) };
  const survival = Math.max(18, Math.min(99, Math.round((1 - avgD / 12.5) * 100)));
  return [{ label: '胜率', score: clamp(stats.winRate || 0), text: `${stats.winRate}%` }, { label: 'KDA', score: clamp(((stats.kda || 0) / 4.2) * 100), text: String(stats.kda) }, { label: '击杀', score: clamp((avgK / 10.5) * 100), text: avgK.toFixed(1) }, outputAxis, assistAxis, { label: '生存', score: survival, text: `${survival}分` }];
}

export function validateSnapshot(input: unknown): Snapshot {
  const source = record(input);
  const profile = record(source.profile);
  const history = record(source.history);
  const syncedAt = iso(source.syncedAt);
  if (source.version !== 1 || typeof source.accountKey !== 'string' || !/^[a-f0-9]{64}$/.test(source.accountKey) || !syncedAt || !text(profile.name)) throw new CardError('INVALID_SNAPSHOT', '同步数据缺少有效的玩家资料或时间。');
  const sourceGames = history.games;
  if (!Array.isArray(sourceGames) || sourceGames.length > MAX_GAMES) throw new CardError('INVALID_SNAPSHOT', '对局数据格式无效。');
  const games: Game[] = sourceGames.filter(isRecord).map(game => {
    if (!integer(game.championId, 10000) || game.championId === 0 || typeof game.won !== 'boolean' || !['kills', 'deaths', 'assists'].every(key => integer(game[key], 1000)) || !supportedMode(game.mode, game.queueId)) throw new CardError('INVALID_SNAPSHOT', '对局统计字段无效。');
    return createGame(Number(game.championId), text(game.championName, 32), game.won, Number(game.kills), Number(game.deaths), Number(game.assists), integer(game.duration, 86400) && game.duration > 0 ? game.duration : undefined, integer(game.queueId, 10000) ? game.queueId : null, String(game.mode), iso(game.endedAt), integer(game.damage, 500_000) ? game.damage : undefined, integer(game.teamDamage, 2_500_000) && game.teamDamage > 0 ? game.teamDamage : undefined, integer(game.teamKills, 5000) && game.teamKills > 0 ? game.teamKills : undefined);
  });
  const status = (section: unknown): SnapshotStatus => ['ready', 'stale', 'unavailable'].includes(String(record(section).status)) ? record(section).status as SnapshotStatus : 'unavailable';
  const assets = record(source.assets);
  const rawChampions = record(assets.champions);
  const championIcons: Record<number, string> = {};
  for (const id of new Set(games.map(game => game.championId))) { const icon = imageData(rawChampions[id]); if (icon && Object.keys(championIcons).length < 3) championIcons[id] = icon; }
  const profileIcon = imageData(assets.profileIcon);
  const profileIconSource = profileIcon && ['client', 'data-dragon', 'reference-match'].includes(String(assets.profileIconSource)) ? assets.profileIconSource as Snapshot['assets']['profileIconSource'] : null;
  const ownedSkins: OwnedSkin[] = records(source.ownedSkins).filter(skin => integer(skin.id, 10_000_000) && Number(skin.id) >= 1000 && integer(skin.championId, 10000) && Number(skin.championId) > 0).slice(0, 600).map(skin => ({ id: Number(skin.id), championId: Number(skin.championId), name: text(skin.name, 48) }));
  const ranked = record(source.ranked);
  return { version: 1, accountKey: source.accountKey, syncedAt, profile: { name: text(profile.name), tag: text(profile.tag, 20), level: integer(profile.level) ? profile.level : null, region: text(profile.region, 40), profileIconId: integer(profile.profileIconId) ? profile.profileIconId : null, backgroundSkinId: integer(profile.backgroundSkinId, 10_000_000) && profile.backgroundSkinId > 0 ? profile.backgroundSkinId : null }, ranked: { status: status(ranked), updatedAt: iso(ranked.updatedAt), solo: rankedEntry(ranked.solo), flex: rankedEntry(ranked.flex) }, history: { status: status(history), updatedAt: iso(history.updatedAt), fetched: integer(history.fetched, MAX_GAMES) ? history.fetched : 0, excluded: integer(history.excluded, MAX_GAMES) ? history.excluded : 0, games }, ownedSkins, assets: { profileIcon, profileIconSource, backgroundArt: imageData(assets.backgroundArt, 480_000), champions: championIcons } };
}

export function mergeSnapshots(previous: Snapshot | null, incoming: unknown): Snapshot {
  const next = validateSnapshot(incoming);
  const current = previous ? validateSnapshot(previous) : null;
  if (!current || current.accountKey !== next.accountKey) return next;
  if (Date.parse(next.syncedAt) < Date.parse(current.syncedAt)) throw new CardError('STALE_SNAPSHOT', '收到的快照比现有数据更旧，已保留现有数据。');
  if (next.ranked.status === 'unavailable' && current.ranked.updatedAt) next.ranked = { ...current.ranked, status: 'stale' };
  if (next.history.status === 'unavailable' && current.history.updatedAt) next.history = { ...current.history, status: 'stale' };
  const sameIcon = next.profile.profileIconId === null || next.profile.profileIconId === current.profile.profileIconId;
  if (next.profile.profileIconId === null) next.profile.profileIconId = current.profile.profileIconId;
  if (sameIcon && !next.assets.profileIcon) { next.assets.profileIcon = current.assets.profileIcon; next.assets.profileIconSource = current.assets.profileIconSource; }
  const sameBg = next.profile.backgroundSkinId === null || next.profile.backgroundSkinId === current.profile.backgroundSkinId;
  if (next.profile.backgroundSkinId === null) next.profile.backgroundSkinId = current.profile.backgroundSkinId;
  if (sameBg && !next.assets.backgroundArt) next.assets.backgroundArt = current.assets.backgroundArt;
  if (!next.ownedSkins.length && current.ownedSkins.length) next.ownedSkins = current.ownedSkins;
  const top = statistics(next.history.games).champions;
  next.assets.champions = Object.fromEntries(top.map(champion => [champion.id, next.assets.champions[champion.id] || current.assets.champions[champion.id]]).filter(entry => typeof entry[1] === 'string')) as Record<number, string>;
  return validateSnapshot(next);
}

export function publicSnapshot(snapshot: Snapshot | null, { includeAssets = true } = {}): Record<string, unknown> {
  if (!snapshot) return { status: 'waiting', profile: null };
  const { accountKey: _privateKey, ...publicData } = snapshot;
  const output = includeAssets ? publicData : { ...publicData, assets: undefined };
  return { ...output, status: 'ready', statistics: statistics(snapshot.history.games) };
}


