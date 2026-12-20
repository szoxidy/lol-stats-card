import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { get } from 'node:http';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { normalizeHistory, normalizeMatchV5History, normalizeRanked, statistics, validateSnapshot, mergeSnapshots, publicSnapshot, CardError, selectHistory } from '../src/model.mjs';
import { parseCommandLine, parseLockfile, createLcuClient, selectClientProcess, fetchSgpByQueues } from '../src/lcu.mjs';
import { collectSnapshot, saveSnapshot, readSnapshot } from '../src/collector.mjs';
import { shouldSyncTransition, runWatcher } from '../src/watcher.mjs';
import { collectRiotSnapshot, isRiotRegion } from '../src/riot.mjs';
import { publishSnapshot } from '../src/publish.mjs';
import { createCardServer } from '../src/server.mjs';
import { renderCard } from '../src/render.mjs';
import { readPlayerConfig } from '../src/settings.mjs';
import { optimizeImage } from '../src/image.mjs';

const timestamp = '2026-11-10T08:00:00.000Z';
const owner = { puuid: 'fixture-owner', summonerId: 7, gameName: '测试玩家', tagLine: '00000', summonerLevel: 8 };
const fixtureAvatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jzpgAAAAASUVORK5CYII=';
function game(id = 1, overrides = {}) {
  return { gameId: id, gameMode: 'CLASSIC', gameType: 'MATCHED_GAME', gameDuration: 1800, gameCreationDate: '2026-11-09T08:00:00.000Z', queueId: 420,
    participantIdentities: [{ participantId: 1, player: { puuid: 'fixture-other' } }, { participantId: 2, player: { puuid: owner.puuid } }],
    participants: [{ participantId: 1, championId: 1, stats: { kills: 99, deaths: 0, assists: 99, win: false } }, { participantId: 2, championId: 103, stats: { kills: 5, deaths: 2, assists: 7, win: true } }], ...overrides };
}
function fixture() {
  return { version: 1, accountKey: 'a'.repeat(64), syncedAt: timestamp,
    profile: { name: owner.gameName, tag: owner.tagLine, level: 8, region: 'fixture-region' },
    ranked: normalizeRanked({ queueMap: { RANKED_SOLO_5x5: { tier: 'GOLD', division: 'IV', leaguePoints: 0, wins: 4, losses: 3 } } }, timestamp),
    history: normalizeHistory({ games: { games: [game()] } }, owner, { 103: { name: '测试英雄' } }, timestamp), assets: { profileIcon: null, champions: {} } };
}
async function sandbox(t) {
  const prefix = path.join(tmpdir(), 'lol-card-test-');
  const directory = await mkdtemp(prefix);
  t.after(async () => { assert.ok(path.resolve(directory).startsWith(path.resolve(prefix))); await rm(directory, { recursive: true, force: true }); });
  return directory;
}
async function service(t, options) {
  const server = createCardServer(options);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}`;
}

test('图片转码缺失、异常或体积不降时保留原图，WebP 不重复编码', async () => {
  const original = 'data:image/jpeg;base64,' + Buffer.alloc(6000).toString('base64');
  assert.equal(await optimizeImage(original, 'backgroundArt', async () => null), original);
  assert.equal(await optimizeImage(original, 'backgroundArt', async () => { throw new Error('timeout'); }), original);
  assert.equal(await optimizeImage(original, 'profileIcon', async () => Buffer.alloc(6001)), original);
  const bytes = await readFile(new URL('../assets/icons/ranks/emerald.webp', import.meta.url));
  const webp = await optimizeImage(original, 'profileIcon', async () => bytes);
  assert.equal(webp, 'data:image/webp;base64,' + bytes.toString('base64'));
  const skipped = () => assert.fail('不应再次转码');
  assert.equal(await optimizeImage(webp, 'profileIcon', skipped), webp);
  assert.equal(await optimizeImage(null, 'backgroundArt', skipped), null);
  const data = fixture();
  data.assets = { profileIcon: webp, backgroundArt: webp };
  assert.equal(validateSnapshot(data).assets.backgroundArt, webp);
});

// fetch 会自动解压，直接读 HTTP 响应以核对传输字节。
async function cardResponse(base, headers = {}, method = 'GET') {
  const url = base + '/card.svg?layout=wide&style=hex&theme=dark&queue=solo&radius=0';
  const response = await new Promise((resolve, reject) => {
    get(url, { headers, method }, resolve).on('error', reject);
  });
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  return { status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) };
}

test('SVG 按 Accept-Encoding 协商，HEAD、304 与各编码的长度和校验标识一致', async t => {
  const base = await service(t, { store: { read: async () => fixture() } });
  const plain = await cardResponse(base);
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.match(plain.body.toString(), /^<svg/);
  const tag = plain.headers.etag;
  for (const [accept, encoding] of [
    ['gzip, br', 'br'], ['gzip', 'gzip'], ['br;q=0, gzip', 'gzip'],
    ['br;q=0.3, GZip;q=0.8', 'gzip'], ['gzip;q=0.5, identity', undefined],
    ['br;q=0, *', 'gzip'], ['identity', undefined], ['deflate', undefined]
  ]) {
    const { status, headers, body } = await cardResponse(base, { 'Accept-Encoding': accept });
    assert.equal(status, 200);
    assert.equal(headers.vary, 'Accept-Encoding');
    assert.equal(headers['content-encoding'], encoding);
    assert.equal(Number(headers['content-length']), body.length);
    assert.equal(headers.etag, tag);
    const decode = { br: brotliDecompressSync, gzip: gunzipSync }[encoding];
    assert.deepEqual(decode ? decode(body) : body, plain.body);
  }
  const headers = { 'Accept-Encoding': 'br' };
  const head = await cardResponse(base, headers, 'HEAD');
  assert.equal(head.headers['content-length'], (await cardResponse(base, headers)).headers['content-length']);
  assert.equal(head.body.length, 0);
  const cached = await cardResponse(base, { ...headers, 'If-None-Match': tag.replace(/^W\//, '') });
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.vary, 'Accept-Encoding');
  assert.equal(cached.body.length, 0);
  assert.equal((await cardResponse(base, { 'Accept-Encoding': '*;q=0' })).status, 406);
});

test('同一同步时间替换图片后，写入与过期重读都会更新 SVG、ETag 和压缩缓存', async t => {
  let snapshot = fixture();
  const token = 'z'.repeat(32);
  const store = { read: async () => snapshot, write: async value => { snapshot = value; return value; } };
  const base = await service(t, { store, syncToken: token });
  const headers = { 'Accept-Encoding': 'gzip' };
  const initial = await cardResponse(base, headers);
  const next = structuredClone(snapshot);
  next.assets.profileIcon = fixtureAvatar;
  const posted = await fetch(base + '/api/snapshot', {
    method: 'PUT', headers: { Authorization: 'Bearer ' + token }, body: JSON.stringify(next)
  });
  assert.equal(posted.status, 200);
  const updated = await cardResponse(base, { ...headers, 'If-None-Match': initial.headers.etag });
  assert.equal(updated.status, 200);
  assert.notEqual(initial.headers.etag, updated.headers.etag);
  assert.ok(gunzipSync(updated.body).includes(fixtureAvatar));
  const br = await cardResponse(base, { 'Accept-Encoding': 'br' });
  snapshot = fixture();
  const later = Date.now() + 31000;
  t.mock.method(Date, 'now', () => later);
  const refreshed = await cardResponse(base, { 'Accept-Encoding': 'br', 'If-None-Match': br.headers.etag });
  assert.equal(refreshed.status, 200);
  assert.deepEqual(brotliDecompressSync(refreshed.body), gunzipSync(initial.body));
});

test('公开源码缺少私人账号配置时使用示例配置，已有配置及格式错误不能被覆盖', async t => {
  const directory = await sandbox(t), file = path.join(directory, 'player.json');
  assert.equal((await readPlayerConfig(file)).tag, 'EXAMPLE');
  await writeFile(file, JSON.stringify({ name: '配置玩家', tag: 'TEST', region: 'HN1' }));
  assert.equal((await readPlayerConfig(file)).name, '配置玩家');
  await writeFile(file, '{invalid');
  await assert.rejects(readPlayerConfig(file), SyntaxError);
});

test('对局关闭大厅界面时仍识别后台客户端，显式进程与多账号分别处理', () => {
  const backend = {Name:'LeagueClient.exe',ProcessId:1}, ui = {Name:'LeagueClientUx.exe',ProcessId:2};
  assert.equal(selectClientProcess([backend]), backend);
  assert.equal(selectClientProcess([backend,ui]), ui);
  assert.equal(selectClientProcess([backend,ui],'1'), backend);
  assert.throws(() => selectClientProcess([backend], '99'), {code:'CLIENT_PID_NOT_FOUND'});
  assert.throws(() => selectClientProcess([backend,{...backend,ProcessId:3}]), {code:'MULTIPLE_CLIENTS'});
});

test('对局只统计本人；重复、重开和未识别对局排除，结束时间包含对局时长', () => {
  const remake = game(2, { gameDuration: 180 }); remake.participants[1].stats.gameEndedInEarlySurrender = true;
  const history = normalizeHistory({ games: { games: [game(), game(), remake, game(3, { participantIdentities: [] }), game(4, { gameMode: 'CHERRY' })] } }, owner, {}, timestamp);
  assert.equal(history.games.length, 1); assert.equal(history.excluded, 4);
  assert.deepEqual(statistics(history.games), { count: 1, wins: 1, losses: 0, winRate: 100, kda: 6, average: ['5.0', '2.0', '7.0'], champions: [{ id: 103, name: '英雄 103', count: 1 }] });
  assert.equal(history.games[0].endedAt, '2026-11-09T08:30:00.000Z');
});

test('模式分类区分单双排、灵活、海克斯、极地与匹配，不将游戏模式相同的队列混合', () => {
  const games = [420, 440, 2400, 450, 400].map(queueId => ({queueId}));
  assert.deepEqual(selectHistory(games, 'solo').games.map(game => game.queueId), [420]);
  assert.deepEqual(selectHistory(games, 'ranked').games.map(game => game.queueId), [420, 440]);
  assert.deepEqual(selectHistory(games, 'hextech').games.map(game => game.queueId), [2400]);
  assert.deepEqual(selectHistory(games, 'aram').games.map(game => game.queueId), [450]);
  assert.deepEqual(selectHistory(games, 'normal').games.map(game => game.queueId), [400]);
  assert.equal(selectHistory(games).games.length, 5);
  assert.throws(() => selectHistory(games, 'unknown'), {code:'QUEUE_INVALID'});
});

test('空历史、未知段位和零死亡分别有明确含义', () => {
  assert.equal(normalizeHistory(null, owner).status, 'unavailable');
  assert.equal(normalizeHistory({ games: { games: [] } }, owner).status, 'ready');
  assert.equal(statistics([]).winRate, null);
  assert.equal(normalizeRanked({}, timestamp).solo, null);
  const g = fixture().history.games[0]; g.deaths = 0;
  assert.equal(statistics([g]).kda, 12);
});

test('近20局包含15场海克斯大乱斗时完整统计，并保留模式与正确展示', () => {
  const rows = Array.from({ length: 20 }, (_, index) => {
    const row = game(index + 1, { gameMode: index < 15 ? 'KIWI' : 'CLASSIC', queueId: index < 15 ? 2400 : 440 });
    row.participants[1].stats.win = index < 12;
    return row;
  });
  const history = normalizeHistory({ games: { games: rows } }, owner, {}, timestamp);
  assert.equal(history.fetched, 20);
  assert.equal(history.excluded, 0);
  assert.equal(history.games.length, 20);
  assert.equal(history.games.filter(g => g.mode === 'KIWI').length, 15);
  assert.equal(statistics(history.games).winRate, 60);
  const data = fixture(); data.history = history; data.profile.region = 'HN1';
  const clean = validateSnapshot(data);
  assert.deepEqual(clean.history.games, history.games);
  const svg = renderCard(clean, { layout: 'wide' });
  assert.ok(svg.includes('海克斯大乱斗'));
  assert.ok(svg.includes('艾欧尼亚'));
  assert.equal(normalizeHistory({ games: [game(21, { gameMode: 'KIWI', queueId: 420 })] }, owner).excluded, 1);
  const invalid = fixture(); invalid.history.games[0].mode = 'KIWI';
  assert.throws(() => validateSnapshot(invalid), { code: 'INVALID_SNAPSHOT' });
});

test('模式参数同步战绩与段位布局，娱乐模式不展示其他队列段位，无匹配对局不混入其他模式', async t => {
  const directory = await sandbox(t), file = path.join(directory, 'profile.json');
  const rows = Array.from({ length: 20 }, (_, index) => {
    const row = game(index + 1, { gameMode: index < 15 ? 'KIWI' : 'CLASSIC', queueId: index < 15 ? 2400 : 440 });
    row.participants[1].stats.win = index < 12;
    return row;
  });
  const data = fixture(); data.history = normalizeHistory({ games: rows }, owner, {}, timestamp);
  data.ranked.flex = { tier: 'DIAMOND', division: 'II', leaguePoints: 65, wins: 12, losses: 8, provisional: false };
  await saveSnapshot(data, file);
  const base = await service(t, { file });
  const flex = await (await fetch(`${base}/card.svg?queue=flex`)).text();
  assert.ok(flex.includes('灵活排位 · 5场'), '模式参数必须显示筛选后的真实场数');
  assert.ok(/data-stat="recent-win-rate"[^>]*>0%/.test(flex), '近期胜率只能使用选中模式的对局');
  assert.ok(flex.includes('12胜 8负'), '灵活排位使用自己的赛季记录，不能使用单双排记录或近期对局覆盖');
  assert.ok(flex.includes('钻石 II'));
  assert.ok(!flex.includes('黄金 IV'), '选择灵活排位不能继续展示单双排段位');
  const hextech = await (await fetch(`${base}/card.svg?queue=hextech`)).text();
  assert.ok(hextech.includes('海克斯大乱斗 · 15场'));
  assert.ok(/data-stat="recent-win-rate"[^>]*>80%/.test(hextech));
  assert.ok(!hextech.includes('钻石 II') && !hextech.includes('黄金 IV'), '娱乐模式没有排位段位，不能借用其他队列');
  const solo = await (await fetch(`${base}/card.svg?queue=solo`)).text();
  assert.ok(solo.includes('单双排 · 0场'));
  assert.ok(/data-stat="recent-win-rate"[^>]*>—/.test(solo));
  assert.ok(solo.includes('黄金 IV'));
  assert.ok(!solo.includes('钻石 II'));
  for (const [queue, present, absent] of [['solo', '黄金 IV', '钻石 II'], ['flex', '钻石 II', '黄金 IV'], ['hextech', '海克斯大乱斗', '黄金 IV']]) {
    const mini = await (await fetch(`${base}/card.svg?layout=compact&queue=${queue}`)).text();
    assert.ok(mini.includes(present), `${queue} Mini应展示对应模式`);
    assert.ok(!mini.includes(absent), `${queue} Mini不能展示其他队列段位`);
  }
  const combined = await (await fetch(`${base}/card.svg?queue=ranked`)).text();
  assert.ok(combined.includes('黄金 IV') && combined.includes('钻石 II'));
  assert.equal((await fetch(`${base}/card.svg?queue=not-a-queue`)).status, 422);
});

test('持久化白名单去掉原始身份/凭据，展示数据不含内部账号哈希', () => {
  const data = fixture(); data.puuid = 'private-fixture'; data.token = 'private-fixture'; data.profile.qq = 'private-fixture'; data.history.games[0].player = owner;
  const clean = validateSnapshot(data);
  assert.ok(!JSON.stringify(clean).includes('private-fixture'));
  assert.ok(!JSON.stringify(clean).includes(owner.puuid));
  assert.ok(!('accountKey' in publicSnapshot(clean)));
  assert.throws(() => validateSnapshot({ ...data, accountKey: '' }));
});

test('/api/profile 为工作台省略内嵌图片，publicSnapshot 默认仍保留完整资产', async t => {
  const data = { ...fixture(), assets: { profileIcon: fixtureAvatar, backgroundArt: fixtureAvatar, champions: {} } };
  const base = await service(t, { store: { read: async () => data } });
  const profile = await (await fetch(`${base}/api/profile`)).json();
  assert.equal(profile.current.assets, undefined);
  assert.equal(publicSnapshot(data).assets.profileIcon, fixtureAvatar);
});

test('接口暂不可用保留同一账号旧战绩，明确标为旧数据；拒收更旧快照', () => {
  const previous = fixture(), incoming = fixture();
  incoming.syncedAt = '2026-11-10T09:00:00.000Z'; incoming.history = normalizeHistory(null, owner);
  const merged = mergeSnapshots(previous, incoming);
  assert.equal(merged.history.status, 'stale'); assert.equal(merged.history.updatedAt, timestamp); assert.equal(merged.history.games.length, 1);
  incoming.accountKey = 'b'.repeat(64);
  assert.equal(mergeSnapshots(previous, incoming).history.games.length, 0);
  assert.throws(() => mergeSnapshots(merged, previous), { code: 'STALE_SNAPSHOT' });
});

test('连接信息只用于回环 GET，禁止添加其他客户端接口', async () => {
  const connection = parseLockfile('LeagueClient:123:29999:fixture-password:https');
  assert.equal(connection.port, 29999);
  assert.equal(parseCommandLine('--app-port=29999 --remoting-auth-token=fixture --rso-platform-id=HN1', 123).region, 'HN1');
  assert.throws(() => parseLockfile('bad:1:99999:fixture:http'));
  await assert.rejects(createLcuClient(connection)('/lol-lobby/v2/lobby'), { code: 'ENDPOINT_FORBIDDEN' });
});

test('采集走阿卡林使用的资料/段位/战绩入口；账号不符时停止', async () => {
  const calls = [];
  const options = { expectedPlayer: { name: owner.gameName, tag: owner.tagLine }, discover: async () => ({ region: 'fixture-region' }), now: () => timestamp,
    makeClient: () => async endpoint => { calls.push(endpoint); if (endpoint === '/lol-summoner/v1/current-summoner') return owner; if (endpoint === '/lol-ranked/v1/current-ranked-stats') return { queueMap: {} }; if (endpoint.includes('/matches?')) return { games: { games: [game()] } }; throw new Error('fixture endpoint unavailable'); } };
  const data = await collectSnapshot(options);
  assert.equal(data.profile.name, owner.gameName); assert.equal(data.history.games.length, 1);
  assert.ok(calls.includes('/lol-ranked/v1/current-ranked-stats'));
  assert.ok(calls.includes('/lol-match-history/v1/products/lol/fixture-owner/matches?begIndex=0&endIndex=19'));
  await assert.rejects(collectSnapshot({ ...options, expectedPlayer: { name: '其他配置', tag: '0' } }), { code: 'ACCOUNT_MISMATCH' });
});

test('客户端图片不可用时按真实头像编号取图，保存后离线仍能显示；不以英雄代替头像', async t => {
  const requested = [];
  const data = await collectSnapshot({
    expectedPlayer: { name: owner.gameName, tag: owner.tagLine },
    discover: async () => ({ region: 'fixture-region' }), now: () => timestamp,
    makeClient: () => async endpoint => {
      if (endpoint === '/lol-summoner/v1/current-summoner') return { ...owner, profileIconId: 42 };
      if (endpoint.includes('/matches?')) return { games: [game()] };
      if (endpoint === '/lol-ranked/v1/current-ranked-stats') return { queueMap: {} };
      throw new Error('本机图片接口不可用');
    },
    resolveProfileIcon: async id => { requested.push(id); return fixtureAvatar; }
  });
  assert.equal(data.profile.profileIconId, 42);
  assert.deepEqual(requested, [42]);
  assert.equal(data.assets.profileIcon, fixtureAvatar);
  assert.equal(data.assets.profileIconSource, 'data-dragon');
  const directory = await sandbox(t), file = path.join(directory, 'profile.json');
  await saveSnapshot(data, file);
  const saved = await readSnapshot(file);
  assert.equal(saved.profile.profileIconId, 42);
  assert.equal(saved.assets.profileIconSource, 'data-dragon');
  assert.ok(renderCard(saved).includes(fixtureAvatar));
  const missing = fixture(); missing.profile.profileIconId = 42;
  const svg = renderCard(missing, { championIcons: { 103: fixtureAvatar } });
  assert.ok(!svg.includes('clip-path="url(#b-ava)"'));
  assert.ok(!svg.includes('左侧图片为近期常用英雄'));
});

test('同一账号头像编号改变且新图未就绪时，不沿用旧头像；同编号失败保留原图', () => {
  const previous = fixture(), incoming = fixture();
  previous.profile.profileIconId = 42; previous.assets.profileIcon = fixtureAvatar;
  incoming.profile.profileIconId = 43;
  assert.equal(mergeSnapshots(previous, incoming).assets.profileIcon, null);
  incoming.profile.profileIconId = 42;
  assert.equal(mergeSnapshots(previous, incoming).assets.profileIcon, fixtureAvatar);
});

test('两端并发发布同一快照，一端失败不影响另一端，不返回认证信息', async () => {
  const calls = [];
  const result = await publishSnapshot(fixture(), { targets: [{ name: '国内', url: 'https://cn.example/lol-card/api/snapshot', tokenEnv: 'TOKEN_CN' }, { name: '国外', url: 'https://global.example/api/snapshot', tokenEnv: 'TOKEN_GLOBAL' }],
    env: { TOKEN_CN: 'c'.repeat(32), TOKEN_GLOBAL: 'g'.repeat(32) }, request: async (url, options) => { calls.push({ host: url.hostname, body: options.body }); if (url.hostname === 'cn.example') throw new Error('fixture failure'); return { ok: true, status: 200 }; } });
  assert.equal(calls.length, 2); assert.equal(calls[0].body, calls[1].body);
  assert.deepEqual(result, [{ name: '国内', ok: false, code: 'UPLOAD_FAILED' }, { name: '国外', ok: true, code: 'SYNCED' }]);
  assert.ok(!JSON.stringify(result).includes('https://')); assert.ok(!JSON.stringify(result).includes('Bearer'));
});

test('两套独立 HTTP 服务：认证写入、SVG 读回、失败保留和禁止跨站同步', async t => {
  const directory = await sandbox(t), data = fixture();
  const common = { localSync: true, collect: async () => { throw new CardError('CLIENT_NOT_RUNNING', '测试未启动客户端'); }, publish: async () => [] };
  const cnFile = path.join(directory, 'cn/profile.json'), globalFile = path.join(directory, 'global/profile.json');
  const cn = await service(t, { ...common, file: cnFile, region: '国内', syncToken: 'c'.repeat(32) });
  const global = await service(t, { ...common, file: globalFile, region: '国外', syncToken: 'g'.repeat(32) });
  const waiting = await (await fetch(`${cn}/card.svg`)).text();
  assert.equal((await (await fetch(`${cn}/api/profile`)).json()).current.status, 'waiting');
  assert.ok(waiting.includes('等待首次更新')); assert.ok(!waiting.includes('2179'));
  assert.equal((await fetch(`${cn}/api/snapshot`, { method: 'PUT', body: JSON.stringify(data) })).status, 401);
  for (const [base, token] of [[cn, 'c'.repeat(32)], [global, 'g'.repeat(32)]]) {
    assert.equal((await fetch(`${base}/api/snapshot`, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(data) })).status, 200);
  }
  assert.equal(await readFile(cnFile, 'utf8'), await readFile(globalFile, 'utf8'));
  assert.equal(await (await fetch(`${cn}/card.svg?theme=light&layout=wide`)).text(), await (await fetch(`${global}/card.svg?theme=light&layout=wide`)).text());
  assert.equal((await fetch(`${cn}/api/sync`, { method: 'POST', headers: { Origin: 'https://elsewhere.example' } })).status, 403);
  assert.equal((await fetch(`${cn}/api/sync`, { method: 'POST', headers: { Origin: cn } })).status, 422);
  assert.deepEqual(await readSnapshot(cnFile), validateSnapshot(data));
  assert.equal((await (await fetch(`${global}/health`)).json()).region, '国外');
  assert.ok(!JSON.stringify(await (await fetch(`${cn}/api/profile`)).json()).includes(data.accountKey));
  const imageResponse = await fetch(`${cn}/card.svg?motion=static`);
  const originalSvg = await imageResponse.text();
  assert.match(imageResponse.headers.get('cache-control'), /max-age=300/);
  assert.equal((await fetch(`${cn}/card.svg?motion=static`, { headers: { 'If-None-Match': imageResponse.headers.get('etag') } })).status, 304);
  const refreshed = structuredClone(data);
  refreshed.syncedAt = refreshed.history.updatedAt = '2026-11-10T08:01:00.000Z';
  refreshed.history.games[0].won = false;
  assert.equal((await fetch(`${cn}/api/snapshot`, { method: 'PUT', headers: { Authorization: `Bearer ${'c'.repeat(32)}` }, body: JSON.stringify(refreshed) })).status, 200);
  const updatedImage = await fetch(`${cn}/card.svg?motion=static`, { headers: { 'If-None-Match': imageResponse.headers.get('etag') } });
  assert.equal(updatedImage.status, 200, '同一图片地址在数据变化后必须返回新卡片，不依赖主页重新构建');
  assert.notEqual(updatedImage.headers.get('etag'), imageResponse.headers.get('etag'));
  assert.notEqual(await updatedImage.text(), originalSvg);
  assert.equal(await (await fetch(`${global}/card.svg?motion=static`)).text(), originalSvg, '尚未接收更新的另一端继续独立展示自己的资料');
});

test('s23 六边形能力卡输出4层圆角六边形雷达、内联头像与顺时针6角依次动效，静态模式去除动画', () => {
  const data = fixture(); data.assets.profileIcon = fixtureAvatar;
  const hexDark = renderCard(data, { style: 'hex', theme: 'dark', motion: 'subtle' });
  assert.ok(hexDark.includes('data-style="hex"'));
  assert.ok(hexDark.includes('class="hex-stroke"'));
  assert.equal((hexDark.match(/class="hex-dot"/g) || []).length, 6);
  assert.ok(hexDark.includes(fixtureAvatar));
  assert.ok(hexDark.includes('胜率') && hexDark.includes('KDA') && hexDark.includes('生存'));
  assert.ok(hexDark.includes('分</text>'));

  // 含同队总伤害与总击杀时，输出与参团显示百分比；旧快照缺字段时平滑回退
  const enriched = fixture();
  enriched.history.games = [{
    ...enriched.history.games[0],
    kills: 8, deaths: 4, assists: 10,
    damage: 26000, duration: 1500, teamDamage: 90000, teamKills: 28
  }];
  const enrichedSvg = renderCard(validateSnapshot(enriched), { style: 'hex', theme: 'dark', motion: 'static' });
  assert.ok(enrichedSvg.includes('>输出</text>') && enrichedSvg.includes('>29%</text>'));
  assert.ok(enrichedSvg.includes('>参团</text>') && enrichedSvg.includes('>64%</text>'));

  const legacy = fixture();
  legacy.history.games = [{ ...legacy.history.games[0], damage: 22500, duration: 1500 }];
  const legacySvg = renderCard(validateSnapshot(legacy), { style: 'hex', theme: 'dark', motion: 'static' });
  assert.ok(legacySvg.includes('>900/分</text>') && legacySvg.includes('>助攻</text>'));

  const hexStatic = renderCard(data, { style: 'hex', theme: 'light', motion: 'static' });
  assert.doesNotMatch(hexStatic, /@keyframes|<script|<animate/);
  assert.ok(hexStatic.includes('data-style="hex"'));
});

test('柔光动效使用平滑扫光并尊重减少动画；静态模式完全去掉动画', () => {
  const animated = renderCard(fixture(), { motion: 'subtle', theme: 'light' });
  assert.match(animated, /class="glass-sheen"/);
  assert.match(animated, /prefers-reduced-motion:reduce/);
  assert.doesNotMatch(animated, /steps\(1,end\)/);
  const still = renderCard(fixture(), { motion: 'static' });
  assert.doesNotMatch(still, /@keyframes|class="glass-sheen"|class="glass-aura"|<script|<animate/);
});

test('默认模式不连接游戏客户端，预览与刷新只读已有快照', async t => {
  const directory = await sandbox(t);
  let calls = 0;
  const base = await service(t, { file: path.join(directory, 'profile.json'), collect: async () => { calls++; return fixture(); } });
  const profile = await (await fetch(`${base}/api/profile`)).json();
  assert.equal(profile.dataSource.automatic, false);
  assert.equal(profile.dataSource.mode, 'remote');
  assert.equal(profile.dataSource.status, 'not_configured');
  await fetch(`${base}/card.svg`);
  assert.equal((await fetch(`${base}/api/sync`, { method: 'POST', headers: { Origin: base } })).status, 403);
  assert.equal(calls, 0);
  const html = await (await fetch(base)).text();
  assert.ok(html.includes('刷新预览')); assert.ok(!html.includes('登录国服客户端'));
});

test('SVG 转义玩家文本，四种外观都保持独立图片和明确数据来源', () => {
  const data = fixture(); data.profile.name = '<script>&"';
  for (const theme of ['dark', 'light']) for (const layout of ['compact', 'wide']) {
    const svg = renderCard(data, { theme, layout });
    assert.ok(!svg.includes('<script>')); assert.ok(svg.includes('&lt;script&gt;'));
    assert.ok(svg.includes('最近同步'));
    assert.doesNotMatch(svg, /(?:href=["']|url\(["']?)https?:\/\//);
    assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'));
    assert.ok(svg.includes(layout === 'wide' ? 'viewBox="0 0 640 350"' : 'viewBox="0 0 420 120"'));
  }
});

test('国服 SGP 按队列优先拉取单双/灵活各最新 20 局并去重，且支持客户端背景皮肤；失败时无感回退 LCU', async () => {
  const requestedTags = [];
  const mergedSgp = await fetchSgpByQueues('HN1', owner.puuid, 'memory-only-jwt', {
    perQueue: 20,
    request: async url => {
      const parsed = new URL(url);
      const tag = parsed.searchParams.get('tag') || '';
      requestedTags.push(tag);
      const qid = tag === 'q_420' ? 420 : tag === 'q_440' ? 440 : tag === 'q_2400' ? 2400 : 450;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          games: [{
            json: {
              gameId: qid * 10 + 1,
              gameMode: qid === 2400 ? 'KIWI' : qid === 450 ? 'ARAM' : 'CLASSIC',
              gameType: 'MATCHED_GAME',
              queueId: qid,
              gameDuration: 1500,
              gameEndTimestamp: Date.parse('2026-11-10T07:00:00.000Z'),
              participants: [{ puuid: owner.puuid, championId: 103, win: true, kills: 8, deaths: 4, assists: 10 }]
            }
          }]
        })
      };
    }
  });
  assert.deepEqual(requestedTags, ['q_420', 'q_440', 'q_2400', 'q_450', '']);
  assert.equal(mergedSgp.length, 4);

  const baseOptions = {
    expectedPlayer: { name: owner.gameName, tag: owner.tagLine },
    discover: async () => ({ region: 'HN1' }),
    now: () => timestamp,
    makeClient: () => async endpoint => {
      if (endpoint === '/lol-summoner/v1/current-summoner') return owner;
      if (endpoint === '/lol-summoner/v1/current-summoner/summoner-profile') return { backgroundSkinId: 103027 };
      if (endpoint === '/lol-game-data/assets/v1/champion-splashes/103/103027.jpg') return fixtureAvatar;
      if (endpoint === '/lol-ranked/v1/current-ranked-stats') return { queueMap: {} };
      if (endpoint === '/lol-league-session/v1/league-session-token') return 'memory-only-jwt';
      if (endpoint.includes('/matches?')) return { games: { games: [game()] } };
      throw new Error('unavailable');
    }
  };
  const viaSgp = await collectSnapshot({ ...baseOptions, fetchSgp: async () => mergedSgp });
  assert.equal(viaSgp.history.games.length, 4);
  assert.equal(selectHistory(viaSgp.history.games, 'solo').games.length, 1);
  assert.equal(selectHistory(viaSgp.history.games, 'flex').games.length, 1);
  assert.equal(viaSgp.profile.backgroundSkinId, 103027);
  assert.match(viaSgp.assets.backgroundArt, /^data:image\/(?:png|webp);base64,/);
  assert.ok(!JSON.stringify(viaSgp).includes('memory-only-jwt'));

  const fallback = await collectSnapshot({ ...baseOptions, fetchSgp: async () => { throw new Error('sgp down'); } });
  assert.equal(fallback.history.games.length, 1);
  assert.equal(normalizeMatchV5History(null, owner.puuid).status, 'unavailable');
});

test('静默推流状态机只在首次上线与对局结算时触发，不重复刷推', () => {
  assert.equal(shouldSyncTransition(null, 'Lobby'), true);
  assert.equal(shouldSyncTransition(null, 'InProgress'), false);
  assert.equal(shouldSyncTransition('Lobby', 'Lobby'), false);
  assert.equal(shouldSyncTransition('InProgress', 'EndOfGame'), true);
  assert.equal(shouldSyncTransition('WaitingForStats', 'Lobby'), true);
  assert.equal(shouldSyncTransition('EndOfGame', 'Lobby'), false);
});

test('海外 Riot 官方 API 自动采集与国服边界隔离，密钥绝不落盘', async t => {
  assert.equal(isRiotRegion('KR'), true);
  assert.equal(isRiotRegion('HN1'), false);
  await assert.rejects(collectRiotSnapshot({ player: { name: '测试', tag: '1', region: 'HN1' }, apiKey: 'RGAPI-fixture' }), { code: 'RIOT_REGION_UNSUPPORTED' });

  const secretKey = 'RGAPI-secret-fixture-key';
  const mockRequest = async (url, init) => {
    assert.equal(init.headers['X-Riot-Token'], secretKey);
    if (url.includes('/accounts/by-riot-id/')) return { ok: true, status: 200, json: async () => ({ puuid: 'riot-puuid-1', gameName: 'Faker', tagLine: 'KR1' }) };
    if (url.includes('/summoners/by-puuid/')) return { ok: true, status: 200, json: async () => ({ summonerLevel: 512, profileIconId: 29 }) };
    if (url.includes('/league/v4/entries/')) return { ok: true, status: 200, json: async () => ([{ queueType: 'RANKED_SOLO_5x5', tier: 'CHALLENGER', rank: 'I', leaguePoints: 1200, wins: 80, losses: 50 }]) };
    if (url.includes('/ids?')) return { ok: true, status: 200, json: async () => (['KR_1']) };
    if (url.includes('/matches/KR_1')) return { ok: true, status: 200, json: async () => ({ metadata: { matchId: 'KR_1' }, info: { gameId: 9001, gameMode: 'CLASSIC', gameType: 'MATCHED_GAME', queueId: 420, gameDuration: 1800, gameEndTimestamp: Date.parse('2026-11-10T07:30:00.000Z'), participants: [{ puuid: 'riot-puuid-1', championId: 103, win: true, kills: 10, deaths: 2, assists: 8 }] } }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const snap = await collectRiotSnapshot({ player: { name: 'Faker', tag: 'KR1', region: 'KR' }, apiKey: secretKey, request: mockRequest, resolveProfileIcon: async () => fixtureAvatar, now: () => timestamp });
  assert.equal(snap.ranked.solo.tier, 'CHALLENGER');
  assert.equal(snap.ranked.solo.division, 'I');
  assert.equal(snap.history.games.length, 1);
  assert.ok(!JSON.stringify(snap).includes(secretKey));

  const directory = await sandbox(t);
  const krBase = await service(t, { file: path.join(directory, 'kr.json'), player: { name: 'Faker', tag: 'KR1', region: 'KR' }, riotApiKey: secretKey, collectRiot: async () => snap, publish: async () => [] });
  const krProfile = await (await fetch(`${krBase}/api/profile`)).json();
  assert.equal(krProfile.dataSource.automatic, true);
  assert.equal(krProfile.dataSource.mode, 'riot-api');

  const cnBase = await service(t, { file: path.join(directory, 'cn.json'), player: { name: '测试', tag: '1', region: 'HN1' }, riotApiKey: secretKey });
  const cnProfile = await (await fetch(`${cnBase}/api/profile`)).json();
  assert.equal(cnProfile.dataSource.automatic, false);
});

test('POST 与 PUT /api/snapshot 均支持真实推送、返回安全错误码，且 /card.svg 允许跨站嵌入', async t => {
  const directory = await sandbox(t);
  const token = 'p'.repeat(32);
  const file = path.join(directory, 'post-sync.json');
  const base = await service(t, { file, syncToken: token, region: '国内' });
  const initial = { ...fixture(), syncedAt: '2026-11-10T08:00:00.000Z' };

  // publishSnapshot 默认以 POST 推送，支持本机回环实测
  const firstPush = await publishSnapshot(initial, {
    targets: [{ name: '国内', url: `${base}/api/snapshot`, tokenEnv: 'LOL_POST_TOKEN' }],
    env: { LOL_POST_TOKEN: token }
  });
  assert.deepEqual(firstPush, [{ name: '国内', ok: true, code: 'SYNCED' }]);

  // 旧快照应透出 STALE_SNAPSHOT 而不是泛化的 HTTP_422，且绝不泄露地址或 Token
  const stalePush = await publishSnapshot({ ...fixture(), syncedAt: '2026-11-10T07:00:00.000Z' }, {
    targets: [{ name: '国内', url: `${base}/api/snapshot`, tokenEnv: 'LOL_POST_TOKEN' }],
    env: { LOL_POST_TOKEN: token }
  });
  assert.deepEqual(stalePush, [{ name: '国内', ok: false, code: 'STALE_SNAPSHOT' }]);
  assert.ok(!JSON.stringify(stalePush).includes(token));
  assert.ok(!JSON.stringify(stalePush).includes('127.0.0.1'));

  // 非法 JSON 返回 400，超限请求体返回 413
  const badJson = await fetch(`${base}/api/snapshot`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: '{bad' });
  assert.equal(badJson.status, 400);
  const tooLarge = await fetch(`${base}/api/snapshot`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: 'x'.repeat(1600 * 1024 + 16) });
  assert.equal(tooLarge.status, 413);

  // /card.svg 带跨站嵌入头，且 radius=0 支持直角满铺（无外框圆角留白）
  const svgRes = await fetch(`${base}/card.svg?layout=wide&style=hex&theme=dark&queue=ranked&radius=0`);
  assert.equal(svgRes.status, 200);
  assert.equal(svgRes.headers.get('access-control-allow-origin'), '*');
  assert.equal(svgRes.headers.get('cross-origin-resource-policy'), 'cross-origin');
  const fullBleedSvg = await svgRes.text();
  assert.ok(fullBleedSvg.includes('data-queue="ranked"'));
  assert.match(fullBleedSvg, /-outer"><rect width="640" height="350" rx="0"\/><\/clipPath>/);
  assert.ok(!fullBleedSvg.includes('rx="19.25"'));
  const defaultSvg = await (await fetch(`${base}/card.svg?layout=wide&style=hex&theme=dark`)).text();
  assert.match(defaultSvg, /-outer"><rect width="640" height="350" rx="20"\/><\/clipPath>/);
  assert.ok(defaultSvg.includes('rx="19.25"'));

  // Vercel Web Fetch 入口同步加载与请求转发回归验证
  const vercelEntry = createRequire(import.meta.url)('../api/card.js');
  assert.equal(typeof vercelEntry.default?.fetch, 'function');
  const healthRes = await vercelEntry.default.fetch(new Request('https://lol.example/health'));
  assert.equal(healthRes.status, 200);
  assert.equal((await healthRes.json()).ok, true);
});

test('外服公开在线查询：命中缓存不重复拉取、不覆盖站长快照、拒绝国服与无密钥请求', async t => {
  const directory = await sandbox(t);
  const file = path.join(directory, 'host.json');
  await saveSnapshot(fixture(), file);

  let lookupCalls = 0;
  const mockRiot = async ({ player }) => {
    lookupCalls += 1;
    const snap = fixture();
    snap.profile = { name: player.name, tag: player.tag, level: 512, region: player.region, profileIconId: null };
    return snap;
  };

  const withKey = await service(t, { file, riotApiKey: 'RGAPI-public-lookup-test', collectRiot: mockRiot, publish: async () => [] });
  const profileInfo = await (await fetch(`${withKey}/api/profile`)).json();
  assert.equal(profileInfo.publicLookup, true);
  assert.ok(profileInfo.riotRegions.includes('KR'));

  const first = await fetch(`${withKey}/card.svg?layout=wide&style=hex&theme=dark&region=KR&name=Faker&tag=KR1`);
  assert.equal(first.status, 200);
  const firstSvg = await first.text();
  assert.ok(firstSvg.includes('Faker'));
  assert.ok(firstSvg.includes('韩服'));
  assert.ok(!firstSvg.includes('RGAPI-public-lookup-test'));

  // 相同查询命中 TTL 缓存，不重复调用 collectRiot
  const second = await fetch(`${withKey}/card.svg?layout=wide&style=hex&theme=light&region=KR&name=Faker&tag=KR1`);
  assert.equal(second.status, 200);
  assert.equal(lookupCalls, 1);

  // 站长快照未被在线查询覆盖
  const hostSvg = await (await fetch(`${withKey}/card.svg?layout=wide&style=hex`)).text();
  assert.ok(hostSvg.includes(owner.gameName));
  assert.ok(!hostSvg.includes('Faker'));

  // 国服大区与无密钥实例返回明确 422 错误
  assert.equal((await fetch(`${withKey}/card.svg?region=HN1&name=Test&tag=123`)).status, 422);
  const noKey = await service(t, { file, riotApiKey: '', collectRiot: mockRiot });
  assert.equal((await fetch(`${noKey}/card.svg?region=KR&name=Faker&tag=KR1`)).status, 422);
});

test('回归：watcher 不泄漏 AbortSignal 监听、Riot 拉局限并发且遇 429 中止、HEAD 与同 key 并发去重及 Vercel 首页 CSP', async t => {
  // 1. watcher 多次轮询后不累积 abort 监听
  const controller = new AbortController();
  let polls = 0;
  let addCount = 0;
  let removeCount = 0;
  const origAdd = controller.signal.addEventListener.bind(controller.signal);
  const origRemove = controller.signal.removeEventListener.bind(controller.signal);
  controller.signal.addEventListener = (...args) => { addCount += 1; return origAdd(...args); };
  controller.signal.removeEventListener = (...args) => { removeCount += 1; return origRemove(...args); };
  await runWatcher({
    discover: async () => {
      polls += 1;
      if (polls >= 6) controller.abort();
      throw new Error('offline');
    },
    idleMs: 1,
    activeMs: 1,
    signal: controller.signal
  });
  assert.ok(polls >= 6);
  assert.equal(removeCount, addCount);

  // 2. Riot 拉取对局并发上限 <= 5 且遇 429 显式抛 RIOT_RATE_LIMITED
  let inFlight = 0;
  let maxInFlight = 0;
  const ids = Array.from({ length: 12 }, (_, i) => `KR_${i + 1}`);
  const limitedRequest = async url => {
    if (url.includes('/accounts/by-riot-id/')) return { ok: true, status: 200, json: async () => ({ puuid: 'p1', gameName: 'Faker', tagLine: 'KR1' }) };
    if (url.includes('/summoners/by-puuid/')) return { ok: true, status: 200, json: async () => ({ summonerLevel: 500, profileIconId: 29 }) };
    if (url.includes('/league/v4/entries/')) return { ok: true, status: 200, json: async () => [] };
    if (url.includes('/ids?')) return { ok: true, status: 200, json: async () => ids };
    if (url.includes('/matches/KR_')) {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(r => setTimeout(r, 8));
      inFlight -= 1;
      return { ok: true, status: 200, json: async () => ({ metadata: { matchId: 'KR_1' }, info: { gameId: Math.random(), gameMode: 'CLASSIC', gameType: 'MATCHED_GAME', queueId: 420, gameDuration: 1800, gameEndTimestamp: Date.parse('2026-11-10T07:30:00.000Z'), participants: [{ puuid: 'p1', championId: 103, win: true, kills: 5, deaths: 1, assists: 5 }] } }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  await collectRiotSnapshot({ player: { name: 'Faker', tag: 'KR1', region: 'KR' }, apiKey: 'RGAPI-k', request: limitedRequest, resolveProfileIcon: async () => fixtureAvatar, now: () => timestamp });
  assert.ok(maxInFlight <= 5, `expected concurrency <= 5, got ${maxInFlight}`);

  await assert.rejects(
    collectRiotSnapshot({
      player: { name: 'Faker', tag: 'KR1', region: 'KR' },
      apiKey: 'RGAPI-k',
      resolveProfileIcon: async () => fixtureAvatar,
      request: async url => {
        if (url.includes('/matches/KR_2')) return { ok: false, status: 429, json: async () => ({}) };
        return limitedRequest(url);
      }
    }),
    { code: 'RIOT_RATE_LIMITED' }
  );

  // 3. 同 key 并发公开查询合并、HEAD /health & /card.svg、vercel.json 首页 CSP
  const directory = await sandbox(t);
  const file = path.join(directory, 'dedup.json');
  await saveSnapshot(fixture(), file);
  let concurrentCalls = 0;
  const slowRiot = async ({ player }) => {
    concurrentCalls += 1;
    await new Promise(r => setTimeout(r, 40));
    const snap = fixture();
    snap.profile = { name: player.name, tag: player.tag, level: 400, region: player.region, profileIconId: null };
    return snap;
  };
  const base = await service(t, { file, riotApiKey: 'RGAPI-dedup', collectRiot: slowRiot, publish: async () => [] });
  const [r1, r2] = await Promise.all([
    fetch(`${base}/card.svg?region=KR&name=Chovy&tag=KR1`),
    fetch(`${base}/card.svg?region=KR&name=Chovy&tag=KR1`)
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(concurrentCalls, 1);

  const headHealth = await fetch(`${base}/health`, { method: 'HEAD' });
  assert.equal(headHealth.status, 200);
  assert.equal(await headHealth.text(), '');
  const headCard = await fetch(`${base}/card.svg`, { method: 'HEAD' });
  assert.equal(headCard.status, 200);
  assert.equal(await headCard.text(), '');

  const vercelConfig = JSON.parse(await readFile(path.resolve('vercel.json'), 'utf8'));
  const rootHeaderRule = vercelConfig.headers?.find(h => h.source === '/');
  assert.ok(rootHeaderRule?.headers?.some(h => h.key === 'Content-Security-Policy' && h.value.includes('https://stats.szoxidy.com')));
});
