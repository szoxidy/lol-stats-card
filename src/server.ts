// @ts-nocheck
import http from 'node:http';
import { isDeepStrictEqual, promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual, createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { CardError, mergeSnapshots, publicSnapshot, statistics, selectHistory } from './model.ts';
import { collectSnapshot, readSnapshot, saveSnapshot, root } from './collector.ts';
import { renderCard } from './render.ts';
import { publishSnapshot } from './publish.ts';
import { readPlayerConfig } from './settings.ts';
import { optimizeImage } from './image.ts';
import { isRiotRegion, collectRiotSnapshot, RIOT_ROUTING } from './riot.ts';

const files = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['public/style.css', 'text/css; charset=utf-8']],
  ['/favicon.svg', ['public/favicon.svg', 'image/svg+xml']],
  ['/favicon.ico', ['public/favicon.svg', 'image/svg+xml']],
  ['/robots.txt', ['public/robots.txt', 'text/plain; charset=utf-8']],
  ['/riot.txt', ['public/riot.txt', 'text/plain; charset=utf-8']],
]);
let clientScriptPromise: Promise<Buffer> | null = null;
function loadClientScript(): Promise<Buffer> {
  if (!clientScriptPromise) clientScriptPromise = readFile(path.join(root, 'src/client/app.ts'), 'utf8').then(source => Buffer.from(`${stripTypeScriptTypes(source, { mode: 'strip' }).trimEnd()}\n`)).catch(error => { clientScriptPromise = null; throw error; });
  return clientScriptPromise;
}
const safeError = error => error instanceof CardError ? { code: error.code, message: error.message } : { code: 'REQUEST_FAILED', message: '操作未完成，已有数据已保留。' };

const compressBr = promisify(brotliCompress);
const compressGzip = promisify(gzip);

function selectEncoding(header) {
  if (!header) return 'identity';
  const weights = new Map();
  for (const item of header.toLowerCase().split(',')) {
    const [name, parameter] = item.trim().split(/\s*;\s*/);
    const weight = parameter === undefined ? 1 : Number(parameter.replace(/^q\s*=\s*/, ''));
    weights.set(name, weight >= 0 && weight <= 1 ? weight : 0);
  }
  let best = null, quality = 0;
  for (const name of ['br', 'gzip', 'identity']) {
    const weight = weights.get(name) ?? (name === 'identity' ? 0 : weights.get('*') ?? 0);
    if (weight > quality) {
      best = name;
      quality = weight;
    }
  }
  if (best) return best;
  return (weights.get('identity') ?? weights.get('*')) === 0 ? null : 'identity';
}

function cardBody(card, encoding) {
  if (encoding === 'identity') return card.svg;
  // 同一张卡片的并发请求复用压缩中的 Promise，失败后允许重试。
  if (!card[encoding]) {
    const compressed = encoding === 'br'
      ? compressBr(card.svg, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })
      : compressGzip(card.svg, { level: 5 });
    card[encoding] = compressed.catch(error => {
      delete card[encoding];
      throw error;
    });
  }
  return card[encoding];
}

let resourcesPromise;
function loadResources() {
  if (!resourcesPromise) {
    resourcesPromise = (async () => {
      const [configuredPlayer, fontBytes, catalogText] = await Promise.all([
        readPlayerConfig(),
        readFile(path.join(root, 'assets/fonts/comfortaa-latin.woff2')),
        readFile(path.join(root, 'assets/champions.json'), 'utf8'),
      ]);
      const championCatalog = JSON.parse(catalogText);
      return {
        configuredPlayer,
        roundedFont: `data:font/woff2;base64,${fontBytes.toString('base64')}`,
        championCatalog,
        championNames: Object.fromEntries(Object.entries(championCatalog).map(([id, champion]) => [id, champion.title || champion.name])),
        championKeys: new Set(Object.values(championCatalog).map(champion => champion.id)),
        championList: Object.values(championCatalog)
          .map(({ id, name, title }) => ({ key: id, name, title }))
          .sort((a, b) => a.title.localeCompare(b.title, 'zh-CN')),
      };
    })().catch(error => { resourcesPromise = null; throw error; });
  }
  return resourcesPromise;
}
const artwork = new Map();
async function loadPresetArt(selected) {
  if (!artwork.has(selected)) artwork.set(selected, (async () => {
    try { return `data:image/webp;base64,${(await readFile(path.join(root, `assets/art/${selected}.webp`))).toString('base64')}`; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    try { return `data:image/jpeg;base64,${(await readFile(path.join(root, `assets/art/${selected}.jpg`))).toString('base64')}`; }
    catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
  })().catch(error => { artwork.delete(selected); throw error; }));
  return artwork.get(selected);
}
async function cardArtwork(name, saved, championKeys) {
  if (!name || name === 'auto') {
    if (saved?.assets?.backgroundArt) return saved.assets.backgroundArt;
    return loadPresetArt('miss-fortune');
  }
  if (['miss-fortune', 'ahri', 'yasuo', 'jinx'].includes(name)) return loadPresetArt(name);
  const match = /^champ:([A-Za-z0-9]+)_(\d{1,3})$/.exec(name);
  if (match && championKeys.has(match[1])) {
    const cacheKey = `champ:${match[1]}_${match[2]}`;
    if (!artwork.has(cacheKey)) {
      if (artwork.size >= 28) artwork.delete(artwork.keys().next().value);
      artwork.set(cacheKey, (async () => {
        const response = await fetch(`https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${encodeURIComponent(match[1])}_${match[2]}.jpg`, { redirect: 'error', signal: AbortSignal.timeout(15000) });
        if (!response.ok) { artwork.delete(cacheKey); return null; }
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length > 420 * 1024 || bytes[0] !== 255 || bytes[1] !== 216) { artwork.delete(cacheKey); return null; }
        return optimizeImage(`data:image/jpeg;base64,${bytes.toString('base64')}`, 'backgroundArt');
      })().catch(() => { artwork.delete(cacheKey); return null; }));
    }
    const resolved = await artwork.get(cacheKey);
    if (resolved) return resolved;
  }
  return loadPresetArt('miss-fortune');
}

const iconFiles = new Map();
async function localIcon(filename, mime) {
  if (!iconFiles.has(filename)) iconFiles.set(filename, readFile(path.join(root, 'assets/icons', filename))
    .then(bytes => `data:image/${mime};base64,${bytes.toString('base64')}`)
    .catch(error => { iconFiles.delete(filename); if (error.code !== 'ENOENT') throw error; return null; }));
  return iconFiles.get(filename);
}

async function cardIcons(snapshot, championNames, queue = 'all') {
  const selection = selectHistory(snapshot?.history?.games || [], queue), games = selection.games.slice(0, 20);
  const ids = new Set([...statistics(games).champions.map(c => c.id), ...games.slice(0, 5).map(game => game.championId)]);
  const rankKeys = ['all', 'ranked'].includes(selection.id) ? ['solo', 'flex'] : ['solo', 'flex'].includes(selection.id) ? [selection.id] : [];
  const tiers = new Set(rankKeys.map(key => snapshot?.ranked?.[key]?.tier).filter(t => t && t !== 'NONE'));
  const [champions, ranks] = await Promise.all([
    Promise.all([...ids].map(async id => [id, await localIcon(`champions/${id}.webp`, 'webp')])),
    Promise.all([...tiers].map(async tier => [tier, await localIcon(`ranks/${tier.toLowerCase()}.webp`, 'webp')]))
  ]);
  return { championIcons: Object.fromEntries(champions.filter(([, icon]) => icon)), rankedEmblems: Object.fromEntries(ranks.filter(([, icon]) => icon)), championNames };
}

function createKvStore(url, token, key = 'lol-card:snapshot', request = fetch) {
  const base = url.replace(/\/+$/, '');
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const exec = async command => {
    const res = await request(base, { method: 'POST', headers, body: JSON.stringify(command), signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new CardError('STORED_DATA_INVALID', `远端存储暂不可用（HTTP ${res.status}）。`);
    return res.json();
  };
  return {
    async read() {
      const payload = await exec(['GET', key]);
      if (payload?.result == null) return null;
      return typeof payload.result === 'string' ? JSON.parse(payload.result) : payload.result;
    },
    async write(snapshot) {
      await exec(['SET', key, JSON.stringify(snapshot)]);
      return snapshot;
    }
  };
}

export function createCardHandler({ file, store, collect = collectSnapshot, collectRiot = collectRiotSnapshot, publish = publishSnapshot, syncToken = process.env.LOL_CARD_SYNC_TOKEN, riotApiKey = process.env.RIOT_API_KEY, localSync = process.env.LOL_CARD_ENABLE_LOCAL_SYNC === '1', player, region = process.env.LOL_CARD_REGION || '本地', lookupTtlMs = 15 * 60 * 1000, lookupRateLimit = 12 } = {}) {
  let busy = false;
  const kvUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const kvToken = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  const storage = store || (kvUrl && kvToken
    ? createKvStore(kvUrl, kvToken, process.env.LOL_CARD_KV_KEY || 'lol-card:snapshot')
    : { read: () => readSnapshot(file), write: snap => saveSnapshot(snap, file) });
  const resolvePlayer = async () => player || (await loadResources()).configuredPlayer;
  const resolveDataSource = resolvedPlayer => (Boolean(riotApiKey && isRiotRegion(resolvedPlayer?.region))
    ? { mode: 'riot-api', status: 'ready', automatic: true }
    : { mode: 'remote', status: 'not_configured', automatic: false });
  const lookupCache = new Map();
  const lookupPending = new Map();
  const lookupQuota = new Map();
  const clientIp = req => {
    const trusted = req.headers['x-vercel-forwarded-for'] || req.headers['cf-connecting-ip'] || req.headers['x-real-ip'];
    if (trusted) return String(trusted).split(',')[0].trim();
    if (req.socket?.remoteAddress) return String(req.socket.remoteAddress).trim();
    const xff = req.headers['x-forwarded-for'];
    return xff ? String(xff).split(',').at(-1).trim() : 'unknown';
  };
  const resolvePublicLookup = async (req, url) => {
    const rawRegion = url.searchParams.get('region');
    const rawName = url.searchParams.get('name');
    const rawTag = url.searchParams.get('tag');
    if (rawRegion == null && rawName == null && rawTag == null) return null;
    const platform = String(rawRegion || '').trim().toUpperCase();
    const gameName = String(rawName || '').trim();
    const tagLine = String(rawTag || '').trim().replace(/^#/, '');
    if (!isRiotRegion(platform)) throw new CardError('RIOT_REGION_UNSUPPORTED', '在线查询仅支持 Riot 海外大区（如 KR、NA1、JP1、EUW1、TW2）；国服请使用本机同步。');
    if (!gameName || gameName.length > 24 || !tagLine || tagLine.length > 8 || /[\/\\\r\n]/.test(gameName + tagLine)) {
      throw new CardError('LOOKUP_INVALID', '请输入有效的 Riot ID 昵称与标签（如 Faker 与 KR1）。');
    }
    if (!riotApiKey) throw new CardError('RIOT_API_KEY_MISSING', '当前站点未开启外服在线查询（未配置 RIOT_API_KEY），可在自托管部署时配置开启。');

    const cacheKey = `${platform}:${gameName.toLowerCase()}#${tagLine.toLowerCase()}`;
    const now = Date.now();
    const cached = lookupCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return { snapshot: cached.snapshot, player: cached.snapshot.profile };
    }
    if (lookupPending.has(cacheKey)) {
      const snapshot = await lookupPending.get(cacheKey);
      return { snapshot, player: snapshot.profile };
    }
    const ip = clientIp(req);
    const windowMs = 5 * 60 * 1000;
    const recent = (lookupQuota.get(ip) || []).filter(ts => now - ts < windowMs);
    if (recent.length >= lookupRateLimit) throw new CardError('RIOT_RATE_LIMITED', '查询过于频繁，请几分钟后再试。');
    recent.push(now);
    if (lookupQuota.size >= 256) lookupQuota.delete(lookupQuota.keys().next().value);
    lookupQuota.set(ip, recent);

    const pending = collectRiot({ player: { name: gameName, tag: tagLine, region: platform }, apiKey: riotApiKey })
      .then(snapshot => {
        if (lookupCache.size >= 48) lookupCache.delete(lookupCache.keys().next().value);
        lookupCache.set(cacheKey, { snapshot, expiresAt: Date.now() + lookupTtlMs });
        return snapshot;
      })
      .finally(() => lookupPending.delete(cacheKey));
    lookupPending.set(cacheKey, pending);
    const snapshot = await pending;
    return { snapshot, player: snapshot.profile };
  };
  let snapshotCache = null;
  const renderedCards = new Map();
  const current = async () => {
    const now = Date.now();
    if (snapshotCache && snapshotCache.expiresAt > now) return snapshotCache.value;
    const previous = snapshotCache;
    const value = await storage.read();
    if (snapshotCache !== previous) return snapshotCache.value;
    // 离线优化只替换图片，保留原 syncedAt。
    if (!isDeepStrictEqual(previous?.value, value)) renderedCards.clear();
    snapshotCache = { value, expiresAt: now + 30_000 };
    return value;
  };
  const persist = async snap => {
    const saved = await storage.write(snap);
    snapshotCache = { value: saved, expiresAt: Date.now() + 30_000 };
    renderedCards.clear();
    return saved;
  };
  const send = (res, status, body, type = 'application/json; charset=utf-8', extra = {}, headOnly = false) => {
    const content = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(content), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...extra });
    res.end(headOnly ? undefined : content);
  };
  const handler = async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/app.js') {
        const body = await loadClientScript();
        send(res, 200, body, 'text/javascript; charset=utf-8', { ETag: `W/"${createHash('sha256').update(body).digest('hex').slice(0, 24)}"`, 'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400' });
        return;
      }
      if (req.method === 'GET' && files.has(url.pathname)) {
        const [filename, type] = files.get(url.pathname);
        const body = await readFile(path.join(root, filename));
        const analytics = url.pathname === '/' ? ' https://stats.szoxidy.com' : '';
        const policy = `default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'${analytics}; connect-src 'self'${analytics}; object-src 'none'; frame-ancestors 'none'`;
        const extra = url.pathname === '/style.css'
          ? { 'Content-Security-Policy': policy, ETag: `W/"${createHash('sha256').update(body).digest('hex').slice(0, 24)}"`, 'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400' }
          : { 'Content-Security-Policy': policy };
        send(res, 200, body, type, extra); return;
      }
      if (req.method === 'GET' && url.pathname === '/api/profile') {
        const resolvedPlayer = await resolvePlayer();
        send(res, 200, { current: publicSnapshot(await current(), { includeAssets: false }), player: resolvedPlayer, region, dataSource: resolveDataSource(resolvedPlayer), publicLookup: Boolean(riotApiKey), riotRegions: Object.keys(RIOT_ROUTING) }); return;
      }
      if (req.method === 'GET' && url.pathname === '/api/champions') {
        const [saved, { championCatalog, championList }] = await Promise.all([current(), loadResources()]);
        const ownedSkins = (saved?.ownedSkins || [])
          .map(s => {
            const key = championCatalog[s.championId]?.id;
            return key ? { value: `champ:${key}_${s.id % 1000}`, name: s.name } : null;
          })
          .filter(Boolean);
        send(res, 200, { ownedSkins, champions: championList }); return;
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/health') {
        send(res, 200, { ok: true, region, hasData: Boolean(await current()), publicLookup: Boolean(riotApiKey), version: '0.1.0' }, 'application/json; charset=utf-8', {}, req.method === 'HEAD'); return;
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/card.svg') {
        const encoding = selectEncoding(req.headers['accept-encoding']);
        if (!encoding) {
          send(res, 406, '', 'text/plain', { Vary: 'Accept-Encoding' });
          return;
        }
        const lookup = await resolvePublicLookup(req, url);
        const [saved, resources] = await Promise.all([lookup ? Promise.resolve(lookup.snapshot) : current(), loadResources()]);
        const resolvedPlayer = lookup ? lookup.player : (player || resources.configuredPlayer);
        const bgParam = url.searchParams.get('background') || 'auto';
        const styleParam = url.searchParams.get('style') || 'glass';
        const queueParam = url.searchParams.get('queue') || 'all';
        const layoutParam = url.searchParams.get('layout') || '';
        const themeParam = url.searchParams.get('theme') || '';
        const radiusParam = url.searchParams.get('radius') || '';
        const motionParam = url.searchParams.get('motion') || '';
        const renderKey = !lookup && saved === snapshotCache?.value
          ? JSON.stringify([layoutParam, styleParam, themeParam, queueParam, radiusParam, bgParam, motionParam])
          : null;
        let cachedCard = renderKey ? renderedCards.get(renderKey) : null;
        if (!cachedCard) {
          const [art, icons] = await Promise.all([cardArtwork(bgParam, saved, resources.championKeys), cardIcons(saved, resources.championNames, queueParam)]);
          // 等待素材时，其他并发请求可能已生成相同的卡片。
          const reusable = renderKey && saved === snapshotCache.value;
          if (reusable) cachedCard = renderedCards.get(renderKey);
          if (!cachedCard) {
            const svg = renderCard(saved, {
              layout: url.searchParams.get('layout'), style: styleParam, theme: url.searchParams.get('theme'),
              queue: queueParam, radius: url.searchParams.get('radius'), player: resolvedPlayer,
              art, background: bgParam, motion: url.searchParams.get('motion'), font: resources.roundedFont, ...icons
            });
            const tag = `W/"${createHash('sha256').update(svg).digest('hex').slice(0, 24)}"`;
            cachedCard = { svg, tag };
            if (reusable) {
              if (renderedCards.size >= 16) renderedCards.delete(renderedCards.keys().next().value);
              renderedCards.set(renderKey, cachedCard);
            }
          }
        }
        const { tag } = cachedCard;
        const headers = {
          ETag: tag,
          Vary: 'Accept-Encoding',
          ...(encoding === 'identity' ? {} : { 'Content-Encoding': encoding }),
          'Cache-Control': 'public, max-age=300, stale-while-revalidate=86400',
          'Access-Control-Allow-Origin': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'",
          ...(url.searchParams.has('download') ? { 'Content-Disposition': 'attachment; filename="lol-card.svg"' } : {})
        };
        const validators = req.headers['if-none-match']?.split(',').map(value => value.trim());
        if (validators?.some(value => value === '*' || value === tag || value === tag.slice(2))) {
          res.writeHead(304, headers); res.end(); return;
        }
        const body = await cardBody(cachedCard, encoding);
        send(res, 200, body, 'image/svg+xml; charset=utf-8', headers, req.method === 'HEAD'); return;
      }
      if (req.method === 'POST' && url.pathname === '/api/sync') {
        const host = req.headers.host || '';
        const isLoopbackHost = /^(?:127\.0\.0\.1|localhost):\d+$/.test(host);
        if (!localSync || !isLoopbackHost || req.headers.origin !== `http://${host}` || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {
          send(res, 403, { code: 'LOCAL_ONLY', message: '请从本机预览页发起客户端同步。' }); return;
        }
        if (busy) { send(res, 409, { code: 'SYNC_BUSY', message: '正在同步，请等待完成。' }); return; }
        busy = true;
        try {
          const saved = await persist(mergeSnapshots(await current(), await collect()));
          let targets;
          try { targets = await publish(saved); }
          catch (error) { targets = [{ name: '远端配置', ok: false, code: error instanceof CardError ? error.code : 'PUBLISH_FAILED' }]; }
          send(res, 200, { ...publicSnapshot(saved), targets });
        }
        finally { busy = false; }
        return;
      }
      if ((req.method === 'POST' || req.method === 'PUT') && url.pathname === '/api/snapshot') {
        const supplied = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : '';
        const a = Buffer.from(supplied), b = Buffer.from(syncToken || '');
        if (!syncToken || b.length < 32 || a.length !== b.length || !timingSafeEqual(a, b)) { send(res, 401, { code: 'UNAUTHORIZED', message: '远端同步未启用或凭据无效。' }); return; }
        if (busy) { send(res, 409, { code: 'SYNC_BUSY', message: '正在保存另一次同步，请稍后重试。' }); return; }
        busy = true;
        try {
          let incoming;
          if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
            incoming = req.body;
          } else {
            let size = 0; const chunks = [];
            for await (const chunk of req) {
              size += chunk.length;
              if (size > 1600 * 1024) { send(res, 413, { code: 'BODY_TOO_LARGE', message: '同步数据超过允许大小。' }); return; }
              chunks.push(chunk);
            }
            try { incoming = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
            catch { send(res, 400, { code: 'INVALID_JSON', message: '同步数据不是有效 JSON。' }); return; }
          }
          const saved = await persist(mergeSnapshots(await current(), incoming));
          send(res, 200, { ok: true, syncedAt: saved.syncedAt });
        } finally { busy = false; }
        return;
      }
      send(res, 404, { message: '没有这个地址。' });
    } catch (error) { if (!res.headersSent) send(res, error instanceof CardError ? 422 : 500, safeError(error)); else res.end(); }
  };

  const tryAcquireLock = () => {
    if (busy) return false;
    busy = true;
    return true;
  };
  const releaseLock = () => { busy = false; };

  return { handler, resolvePlayer, current, persist, collectRiot, publish, riotApiKey, tryAcquireLock, releaseLock };
}

export function createCardServer(options = {}) {
  const { riotIntervalMs = Number(process.env.LOL_CARD_RIOT_INTERVAL_MS || 15 * 60 * 1000) } = options;
  const ctx = createCardHandler(options);
  const server = http.createServer(ctx.handler);

  if (ctx.riotApiKey) {
    let timer = null;
    const refreshRiot = async () => {
      if (!ctx.tryAcquireLock()) return;
      try {
        const resolvedPlayer = await ctx.resolvePlayer();
        if (!isRiotRegion(resolvedPlayer?.region)) return;
        const incoming = await ctx.collectRiot({ player: resolvedPlayer, apiKey: ctx.riotApiKey });
        const saved = await ctx.persist(mergeSnapshots(await ctx.current(), incoming));
        await ctx.publish(saved).catch(() => []);
      } catch { /* 保留已有快照，下次周期再试 */ }
      finally { ctx.releaseLock(); }
    };
    timer = setInterval(refreshRiot, Math.max(60_000, riotIntervalMs));
    timer.unref();
    server.on('close', () => clearInterval(timer));
    refreshRiot();
  }
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.LOL_CARD_PORT || 4187), host = process.env.LOL_CARD_HOST || '127.0.0.1';
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('LOL_CARD_PORT 必须是有效端口。');
  const server = createCardServer();
  server.on('error', () => { console.error('本地服务启动失败，请检查端口是否被占用。'); process.exitCode = 1; });
  let shuttingDown = false;
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      if (shuttingDown) return;
      shuttingDown = true;
      server.close(() => process.exit(0));
    });
  }
  server.listen(port, host, () => console.log(`英雄联盟卡片预览：http://${host}:${port}`));
}




