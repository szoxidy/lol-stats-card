// @ts-nocheck
import { statistics, selectHistory, radarMetrics } from './model.ts';
import { motionLayers } from './motion.ts';
import type { Game, RankedEntry, Snapshot, PlayerConfig } from './types.ts';

type Point = { x: number; y: number };
type Theme = { hue: number; accent: string; accentDeep: string; secondary: string; darkBase: string; lightBase: string; artY: number };
type RenderPlayer = PlayerConfig & { level?: number | null; profileIconId?: number | null };
type RenderOptions = {
  layout?: string | null;
  style?: string | null;
  theme?: string | null;
  background?: string | null;
  queue?: string | null;
  motion?: string | null;
  radius?: string | number | null;
  player?: RenderPlayer | null;
  art?: string | null;
  font?: string | null;
  championIcons?: Record<number, string>;
  rankedEmblems?: Record<string, string>;
  championNames?: Record<number, string>;
  demo?: boolean;
};

const escape = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch] || '');
const TIERS = { IRON: '黑铁', BRONZE: '黄铜', SILVER: '白银', GOLD: '黄金', PLATINUM: '铂金', EMERALD: '翡翠', DIAMOND: '钻石', MASTER: '超凡大师', GRANDMASTER: '傲世宗师', CHALLENGER: '最强王者', NONE: '未定级' };
const REGIONS = { HN1: '艾欧尼亚', KR: '韩服', NA1: '美服', JP1: '日服', TW2: '台服', EUW1: '欧西', EUN1: '欧北', OC1: '大洋洲' };
const rankName = (rank: RankedEntry | null | undefined): string => rank ? `${TIERS[rank.tier as keyof typeof TIERS] || rank.tier}${rank.division ? ` ${rank.division}` : ''}` : '未定级';
const regionName = (region: string | undefined): string => REGIONS[region as keyof typeof REGIONS] || region || '国服';
const formatDate = (value: string | null | undefined): string => value ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value)) : '';
const modeName = (game: Game): string => ({ 420: '单双排', 440: '灵活排位', 450: '大乱斗', 2400: '海克斯大乱斗' } as Record<number, string>)[game.queueId || 0] || (game.mode === 'CLASSIC' ? '匹配' : '其他');
const seasonRecord = (rank: RankedEntry | null | undefined): string => rank && rank.wins !== null && rank.losses !== null
  ? `${rank.wins}胜 ${rank.losses}负${rank.wins + rank.losses ? ` · ${(rank.wins / (rank.wins + rank.losses) * 100).toFixed(0)}%` : ''}`
  : '';
const seasonWinRate = (rank: RankedEntry | null | undefined): string => rank && rank.wins !== null && rank.losses !== null && (rank.wins + rank.losses) > 0
  ? `${(rank.wins / (rank.wins + rank.losses) * 100).toFixed(0)}%`
  : '';
const shortText = (value: unknown, max: number): string => {
  const chars = Array.from(String(value ?? ''));
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
};
const parseOuterRadius = (value: string | number | null | undefined, fallback: number): number => {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 32 ? parsed : fallback;
};

const THEMES: Record<string, Theme> = {
  auto: { hue: 348, accent: '#fdba74', accentDeep: '#c2410c', secondary: '#f43f5e', darkBase: '#130b12', lightBase: '#f7f1ec', artY: -16 },
  'miss-fortune': { hue: 348, accent: '#fdba74', accentDeep: '#c2410c', secondary: '#f43f5e', darkBase: '#130b12', lightBase: '#f7f1ec', artY: -16 },
  ahri: { hue: 334, accent: '#f472b6', accentDeep: '#be185d', secondary: '#c084fc', darkBase: '#110c1a', lightBase: '#f6eff4', artY: -22 },
  yasuo: { hue: 192, accent: '#5eead4', accentDeep: '#0f766e', secondary: '#38bdf8', darkBase: '#0a1318', lightBase: '#ecf5f7', artY: -24 },
  jinx: { hue: 332, accent: '#f472b6', accentDeep: '#be185d', secondary: '#38bdf8', darkBase: '#0c101e', lightBase: '#f5eff4', artY: -20 }
};

const CHAMPION_HUES: Record<number, number> = {
  21: 348, 55: 350, 103: 334, 157: 192, 222: 332, 145: 256, 18: 215, 99: 38, 81: 205, 238: 352, 64: 24, 92: 158, 131: 215, 39: 342
};

function resolveHexHue(bgKey: string | null | undefined, snapshot: Snapshot | null) {
  const key = bgKey || 'auto';
  if (key !== 'auto' && THEMES[key]) return THEMES[key].hue;
  const skinId = snapshot?.profile?.backgroundSkinId;
  if (typeof skinId === 'number' && skinId >= 1000) {
    const champId = Math.floor(skinId / 1000);
    if (CHAMPION_HUES[champId] != null) return CHAMPION_HUES[champId];
  }
  return THEMES.auto.hue;
}

function roundedPolygonPath(points: Point[], radius = 4): string {
  const n = points.length;
  let d = '';
  for (let i = 0; i < n; i++) {
    const p0 = points[(i - 1 + n) % n];
    const p1 = points[i];
    const p2 = points[(i + 1) % n];
    const v1x = p0.x - p1.x, v1y = p0.y - p1.y;
    const v2x = p2.x - p1.x, v2y = p2.y - p1.y;
    const l1 = Math.hypot(v1x, v1y) || 1;
    const l2 = Math.hypot(v2x, v2y) || 1;
    const r = Math.min(radius, l1 * 0.4, l2 * 0.4);
    const a = { x: p1.x + (v1x / l1) * r, y: p1.y + (v1y / l1) * r };
    const b = { x: p1.x + (v2x / l2) * r, y: p1.y + (v2y / l2) * r };
    d += `${i === 0 ? 'M' : 'L'}${a.x.toFixed(2)},${a.y.toFixed(2)}Q${p1.x.toFixed(2)},${p1.y.toFixed(2)} ${b.x.toFixed(2)},${b.y.toFixed(2)}`;
  }
  return `${d}Z`;
}

function hexVertices(cx: number, cy: number, radius: number, startDeg = -120): Point[] {
  return Array.from({ length: 6 }, (_, i) => {
    const rad = ((startDeg + i * 60) * Math.PI) / 180;
    return { x: cx + Math.cos(rad) * radius, y: cy + Math.sin(rad) * radius };
  });
}

function renderHexCard(snapshot: Snapshot | null, options: RenderOptions = {}): string {
  const width = 640;
  const height = 350;
  const light = options.theme === 'light';
  const requestedBackground = options.background || 'auto';
  const bgKey = THEMES[requestedBackground] ? requestedBackground : 'auto';
  const mood = THEMES[bgKey];
  const hue = resolveHexHue(bgKey, snapshot);
  const uid = `h${light ? 'l' : 'd'}-${bgKey.replace(/[^a-z0-9]/gi, '').slice(0, 4)}-${(options.queue || 'all').slice(0, 3)}`;
  const animated = (options.motion || 'subtle') !== 'static';

  const c = light
    ? {
        bg: `hsl(${hue}, 26%, 86%)`,
        deck: `hsl(${hue}, 26%, 86%)`,
        tile: `hsl(${hue}, 26%, 94%)`,
        tileOpacity: '0.38',
        tileStroke: '#ffffff',
        accent: `hsl(${hue}, 74%, 42%)`,
        accentFill: `hsl(${hue}, 78%, 50%)`,
        text: `hsl(${hue}, 32%, 9%)`,
        sub: `hsl(${hue}, 22%, 20%)`,
        muted: `hsl(${hue}, 18%, 28%)`,
        win: '#047857',
        loss: '#be123c',
        lpSolo: '#047857',
        lpFlex: '#0369a1',
        badgeFill: `hsl(${hue}, 28%, 95%)`,
        badgeOpacity: '0.46',
        rim: `hsl(${hue}, 18%, 45%)`
      }
    : {
        bg: `hsl(${hue}, 11%, 9%)`,
        deck: `hsl(${hue}, 11%, 11.5%)`,
        tile: `hsl(${hue}, 12%, 12%)`,
        tileOpacity: '0.46',
        tileStroke: '#ffffff',
        accent: `hsl(${hue}, 92%, 72%)`,
        accentFill: `hsl(${hue}, 88%, 64%)`,
        text: '#f8fafc',
        sub: `hsl(${hue}, 12%, 78%)`,
        muted: `hsl(${hue}, 10%, 64%)`,
        win: '#34d399',
        loss: '#fb7185',
        lpSolo: '#6ee7b7',
        lpFlex: '#7dd3fc',
        badgeFill: `hsl(${hue}, 12%, 11%)`,
        badgeOpacity: '0.52',
        rim: `hsl(${hue}, 20%, 40%)`
      };

  const profile = (snapshot?.profile || options.player || { name: '英雄联盟', tag: '', region: '国服' }) as RenderPlayer;
  const name = profile.name || '英雄联盟';
  const region = regionName(profile.region);
  const allGames = snapshot?.history?.games || [];
  const selection = selectHistory(allGames, options.queue || 'all');
  const recentWindow = selection.games.slice(0, 20);
  const available = snapshot?.history && snapshot.history.status !== 'unavailable';
  const stats = available ? statistics(recentWindow) : null;
  const solo = snapshot?.ranked?.solo;
  const flex = snapshot?.ranked?.flex;
  const focusedRank = selection.id === 'solo' || selection.id === 'flex';
  const bothRanks = selection.id === 'all' || selection.id === 'ranked';
  const selectedRank = selection.id === 'flex' ? flex : solo;
  const syncedDesc = options.demo ? '演示资料' : snapshot ? `最近同步 ${formatDate(snapshot.syncedAt)}` : '等待首次更新';
  const scope = `${selection.label} · ${stats?.count ?? 0}场`;

  const txt = (x: number | string, y: number | string, content: unknown, size = 12, color = c.text, weight = 400, attrs = '') =>
    `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}" ${attrs}>${escape(content)}</text>`;

  const embedded = new Map();
  const image = (href: string | null | undefined, x: number, y: number, w: number, h = w, attrs = '', aspect = 'xMidYMid meet') => {
    if (!href) return '';
    const key = `${aspect}|${href}`;
    if (!embedded.has(key)) embedded.set(key, { id: `${uid}-img-${embedded.size}`, href, aspect });
    return `<g ${attrs}><svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="0 0 1 1"><use href="#${embedded.get(key).id}"/></svg></g>`;
  };

  const champIcon = (id: number): string | undefined => snapshot?.assets?.champions?.[id] || options.championIcons?.[id];
  const champLabel = (id: number, fallback?: string): string => options.championNames?.[id] || fallback || `英雄 ${id}`;
  const emblem = (rank: RankedEntry | null | undefined, x: number, y: number, size: number): string => image(rank?.tier ? options.rankedEmblems?.[rank.tier] : undefined, x, y, size, size, 'class="rank-crest"');
  const avatar = snapshot?.assets?.profileIcon;
  const heroArt = options.art || snapshot?.assets?.backgroundArt || null;

  // 4 层同心圆角六边形雷达（顺时针 6 角依次入场）
  const rcx = 144, rcy = 238, rMax = 64;
  const axes = radarMetrics(recentWindow);
  const gridRings = [
    [0.25, 0.22],
    [0.5, 0.36],
    [0.75, 0.24],
    [1, 0.72]
  ].map(([ratio, op], idx) =>
    `<path class="hex-ring" style="animation-delay:${idx * 55}ms" d="${roundedPolygonPath(hexVertices(rcx, rcy, rMax * ratio), 4)}" fill="none" stroke="${c.accent}" stroke-width="${ratio === 1 ? '1.3' : '1'}" opacity="${op}"/>`
  ).join('');

  const outerPts = hexVertices(rcx, rcy, rMax);
  const spokes = outerPts.map((p, i) =>
    `<line class="hex-spoke" style="animation-delay:${180 + i * 80}ms" pathLength="100" x1="${rcx}" y1="${rcy}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" stroke="${c.accent}" stroke-width="0.9" opacity="0.26"/>`
  ).join('');

  const dataPts = axes.map((axis, i) => {
    const rad = ((-120 + i * 60) * Math.PI) / 180;
    const dist = stats?.count ? rMax * (axis.score / 100) : rMax * 0.18;
    return { x: rcx + Math.cos(rad) * dist, y: rcy + Math.sin(rad) * dist };
  });
  const polyD = stats?.count ? roundedPolygonPath(dataPts, 4) : '';
  const dataPoly = stats?.count
    ? `<path class="hex-fill" d="${polyD}" fill="url(#${uid}-rfill)" stroke="none"/>`
      + `<path class="hex-stroke" pathLength="100" d="${polyD}" fill="none" stroke="${c.accent}" stroke-width="1.9" stroke-linejoin="round"/>`
      + dataPts.map((p, i) => `<circle class="hex-dot" style="transform-origin:${p.x.toFixed(1)}px ${p.y.toFixed(1)}px;animation-delay:${260 + i * 85}ms" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.8" fill="${c.accent}" stroke="${c.deck}" stroke-width="1"/>`).join('')
    : '';

  const labelOffsets = [
    { dx: -14, dy: -16, anchor: 'middle' },
    { dx: 14, dy: -16, anchor: 'middle' },
    { dx: 16, dy: -1, anchor: 'start' },
    { dx: 14, dy: 16, anchor: 'middle' },
    { dx: -14, dy: 16, anchor: 'middle' },
    { dx: -16, dy: -1, anchor: 'end' }
  ];
  const axisLabels = axes.map((axis, i) => {
    const p = outerPts[i];
    const off = labelOffsets[i];
    const lx = (p.x + off.dx).toFixed(1);
    const ly = (p.y + off.dy).toFixed(1);
    return `<g class="hex-lbl" style="animation-delay:${220 + i * 85}ms">${txt(lx, ly, axis.label, 9.5, c.sub, 600, `text-anchor="${off.anchor}"`)}${txt(lx, (Number(ly) + 12).toFixed(1), axis.text, 9.5, c.text, 700, `class="mono" opacity="0.86" text-anchor="${off.anchor}"`)}</g>`;
  }).join('');

  // 右上角圆角六边形等级徽章；模式胶囊移到左侧与头像上下对齐
  const lvCx = 584, lvCy = 60;
  const lvHexOuter = roundedPolygonPath(hexVertices(lvCx, lvCy, 31, -90), 5);
  const lvHexInner = roundedPolygonPath(hexVertices(lvCx, lvCy, 26, -90), 4);
  const queuePillText = selection.id === 'all' ? '全部模式' : selection.label;
  const queuePillW = Math.max(58, 18 + Array.from(queuePillText).length * 10);

  const tileClips: string[] = [];
  const tileGlass = (id: string, x: number, y: number, w: number, h: number, rx: number) => {
    const cid = `${uid}-g-${id}`;
    tileClips.push(`<clipPath id="${cid}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}"/></clipPath>`);
    return (heroArt ? `<g clip-path="url(#${cid})"><use href="#${uid}-blur"/></g>` : '')
      + `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${c.tile}" fill-opacity="${c.tileOpacity}" stroke="${c.tileStroke}" stroke-opacity="${light ? '0.30' : '0.13'}" stroke-width="0.9"/>`;
  };

  const topChamps = stats?.champions || [];
  const rightTop = bothRanks
    ? ([
        [solo, '单双排', 286, c.lpSolo],
        [flex, '灵活排位', 456, c.lpFlex]
      ] as Array<[RankedEntry | null, string, number, string]>).map(([rank, label, x, lpCol], idx) => `
        ${tileGlass(`rk${idx}`, x, 142, 160, 84, 14)}
        ${emblem(rank, x + 10, 162, 44)}
        ${txt(x + 60, 179, rankName(rank), 14.5, c.text, 700)}
        ${txt(x + 60, 197, rank?.leaguePoints != null ? `${rank.leaguePoints} LP` : '—', 11, lpCol, 700, 'class="mono"')}
        ${txt(x + 60, 213, `${label}${seasonWinRate(rank) ? ` · ${seasonWinRate(rank)}` : ''}`, 9, c.muted, 500)}
      `).join('')
    : focusedRank
      ? `
        ${tileGlass('rk0', 286, 142, 330, 84, 14)}
        ${emblem(selectedRank, 300, 156, 56)}
        ${txt(368, 181, rankName(selectedRank), 20, c.text, 700)}
        ${txt(368, 203, selectedRank?.leaguePoints != null ? `${selectedRank.leaguePoints} LP` : '—', 12.5, selection.id === 'flex' ? c.lpFlex : c.lpSolo, 700, 'class="mono"')}
        ${seasonWinRate(selectedRank) ? txt(598, 181, seasonWinRate(selectedRank), 18, c.text, 800, 'class="mono" text-anchor="end"') : ''}
        ${Number.isInteger(selectedRank?.wins) && Number.isInteger(selectedRank?.losses) ? txt(598, 201, `${selectedRank.wins}W ${selectedRank.losses}L`, 10.5, c.muted, 600, 'class="mono" text-anchor="end"') : ''}
      `
      : `
        ${tileGlass('rk0', 286, 142, 330, 84, 14)}
        ${topChamps.length
          ? topChamps.map((ch, i) => {
              const x = 300 + i * 106;
              const cGames = recentWindow.filter(g => g.championId === ch.id);
              const cWr = cGames.length ? Math.round(cGames.filter(g => g.won).length / cGames.length * 100) : 0;
              const ic = champIcon(ch.id);
              return `${ic ? image(ic, x, 164, 38, 38, `clip-path="url(#${uid}-fc-${i})"`, 'xMidYMid slice') : `<rect x="${x}" y="164" width="38" height="38" rx="9" fill="${c.deck}"/>`}${txt(x + 44, 180, shortText(champLabel(ch.id, ch.name), 4), 10.5, c.text, 700)}${txt(x + 44, 196, `${ch.count}场 ${cWr}%`, 9, c.muted, 600, 'class="mono"')}`;
            }).join('')
          : txt(451, 188, '—', 16, c.muted, 600, 'text-anchor="middle"')}
      `;
  const radarTile = tileGlass('rad', 20, 142, 250, 188, 16);
  const statsTile = tileGlass('st', 286, 238, 330, 92, 14);

  const sparkGames = recentWindow.slice(0, 16);
  const slotCount = sparkGames.length;
  const barW = slotCount > 0 ? Math.min(26, (294 - (slotCount - 1) * 4.5) / slotCount) : 14;
  const barStrip = sparkGames.map((g, i) => {
    const x = 304 + i * (barW + 4.5);
    return `<rect class="hex-bar" style="transform-origin:${(x + barW / 2).toFixed(1)}px 315.5px;animation-delay:${360 + i * 28}ms" x="${x.toFixed(1)}" y="309" width="${barW.toFixed(1)}" height="6.5" rx="2.5" fill="${g.won ? c.win : c.loss}" fill-opacity="${g.won ? '0.92' : '0.32'}"><title>${escape(`${i + 1}：${champLabel(g.championId, g.championName)} · ${g.won ? '胜利' : '失败'}`)}</title></rect>`;
  }).join('');

  const topAvatars = topChamps.map((ch, i) => {
    const x = 492 + i * 37;
    const ic = champIcon(ch.id);
    return `<g><title>${escape(`${champLabel(ch.id, ch.name)} · ${ch.count}场`)}</title><circle cx="${x + 17}" cy="272" r="18" fill="${c.deck}" stroke="${c.accent}" stroke-opacity="0.6" stroke-width="1.3"/>${ic ? image(ic, x, 255, 34, 34, `clip-path="url(#${uid}-tc-${i})"`, 'xMidYMid slice') : txt(x + 17, 276, '?', 10, c.muted, 600, 'text-anchor="middle"')}</g>`;
  }).join('');

  const extraClips = `<clipPath id="${uid}-ava"><rect x="24" y="26" width="68" height="68" rx="18"/></clipPath>`
    + `<clipPath id="${uid}-banner"><rect width="640" height="148"/></clipPath>`
    + [0, 1, 2].map(i => `<clipPath id="${uid}-tc-${i}"><circle cx="${509 + i * 37}" cy="272" r="16.5"/></clipPath>`).join('')
    + [0, 1, 2].map(i => `<clipPath id="${uid}-fc-${i}"><rect x="${300 + i * 106}" y="164" width="38" height="38" rx="9"/></clipPath>`).join('');

  const animStyle = animated
    ? `<style>
      @keyframes hexRing{0%{opacity:0;transform:scale(.62)}100%{transform:scale(1)}}
      @keyframes hexDraw{0%{stroke-dashoffset:100}100%{stroke-dashoffset:0}}
      @keyframes hexBloom{0%{opacity:0;transform:scale(.82)}100%{opacity:1;transform:scale(1)}}
      @keyframes hexBreath{0%,100%{opacity:1}50%{opacity:.82}}
      @keyframes hexDot{0%{opacity:0;transform:scale(0)}65%{opacity:1;transform:scale(1.35)}100%{opacity:1;transform:scale(1)}}
      @keyframes hexFade{0%{opacity:0;transform:translateY(5px)}100%{opacity:1;transform:translateY(0)}}
      @keyframes hexBar{0%{opacity:0;transform:scaleY(.15)}100%{opacity:1;transform:scaleY(1)}}
      .hex-ring{transform-origin:${rcx}px ${rcy}px;animation:hexRing 520ms cubic-bezier(.22,1,.36,1) both}
      .hex-spoke{stroke-dasharray:100;stroke-dashoffset:100;animation:hexDraw 360ms ease-out both}
      .hex-stroke{stroke-dasharray:100;stroke-dashoffset:100;animation:hexDraw 760ms cubic-bezier(.4,0,.2,1) 240ms forwards}
      .hex-fill{transform-origin:${rcx}px ${rcy}px;animation:hexBloom 520ms cubic-bezier(.22,1,.36,1) 540ms both,hexBreath 6s ease-in-out 1.4s infinite}
      .hex-dot{animation:hexDot 380ms cubic-bezier(.34,1.56,.64,1) both}
      .hex-lbl{animation:hexFade 360ms ease-out both}
      .hex-bar{animation:hexBar 320ms cubic-bezier(.22,1,.36,1) both}
      .hex-f1{animation:hexFade 440ms ease-out 60ms both}
      .hex-f2{animation:hexFade 440ms ease-out 180ms both}
      .hex-f3{animation:hexFade 440ms ease-out 280ms both}
      @media(prefers-reduced-motion:reduce){.hex-ring,.hex-spoke,.hex-stroke,.hex-fill,.hex-dot,.hex-lbl,.hex-bar,.hex-f1,.hex-f2,.hex-f3{animation:none!important;opacity:1!important;transform:none!important;stroke-dashoffset:0!important}}
    </style>`
    : '';

  const avatarNode = avatar
    ? image(avatar, 24, 26, 68, 68, `clip-path="url(#${uid}-ava)"`, 'xMidYMid slice')
    : `<rect x="24" y="26" width="68" height="68" rx="18" fill="${c.tile}"/>${txt(58, 65, '—', 14, c.muted, 600, 'text-anchor="middle"')}`;

  const imagesDef = [...embedded.values()].map(({ id, href, aspect }) =>
    `<image id="${id}" width="1" height="1" href="${href}" preserveAspectRatio="${aspect}"/>`
  ).join('');
  const fontRule = options.font ? `@font-face{font-family:CardNum;src:url(${options.font}) format('woff2');font-weight:400 800;}` : '';
  const outerRadius = parseOuterRadius(options.radius, 20);
  const outerRim = outerRadius > 0
    ? `\n  <rect x="0.75" y="0.75" width="${width - 1.5}" height="${height - 1.5}" rx="${Math.max(0, outerRadius - 0.75)}" fill="none" stroke="${c.rim}" stroke-opacity="${light ? '0.22' : '0.26'}" stroke-width="1"/>`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title desc" data-queue="${selection.id}" data-style="hex">
  <title id="title">${escape(name)} · League of Legends</title>
  <desc id="desc">${escape(`${name}（${region}），${scope}，${syncedDesc}。`)}</desc>
  <style>${fontRule}text{font-family:"Segoe UI Variable","PingFang SC","Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif;font-variant-numeric:tabular-nums}.mono{font-family:CardNum,"Segoe UI Variable","PingFang SC","Microsoft YaHei UI",monospace}image{image-rendering:auto}</style>${animStyle}
  <defs>
    ${heroArt ? `<image id="${uid}-art" width="640" height="385" href="${heroArt}" preserveAspectRatio="xMidYMin slice"/><filter id="${uid}-frost" x="-8%" y="-8%" width="116%" height="116%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="14"/></filter><g id="${uid}-blur" filter="url(#${uid}-frost)"><use href="#${uid}-art" y="0"/></g>` : ''}
    ${imagesDef}
    <clipPath id="${uid}-outer"><rect width="${width}" height="${height}" rx="${outerRadius}"/></clipPath>
    ${extraClips}${tileClips.join('')}
    <linearGradient id="${uid}-bgrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${c.deck}" stop-opacity="${light ? '0.04' : '0.10'}"/>
      <stop offset="44%" stop-color="${c.deck}" stop-opacity="${light ? '0.10' : '0.28'}"/>
      <stop offset="100%" stop-color="${c.deck}" stop-opacity="${light ? '0.22' : '0.52'}"/>
    </linearGradient>
    <linearGradient id="${uid}-bhgrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${c.deck}" stop-opacity="${light ? '0.52' : '0.78'}"/>
      <stop offset="44%" stop-color="${c.deck}" stop-opacity="${light ? '0.08' : '0.14'}"/>
      <stop offset="100%" stop-color="${c.deck}" stop-opacity="${light ? '0.12' : '0.30'}"/>
    </linearGradient>
    <radialGradient id="${uid}-rfill" cx="50%" cy="50%" r="55%">
      <stop offset="0%" stop-color="${c.accentFill}" stop-opacity="${light ? '0.18' : '0.20'}"/>
      <stop offset="100%" stop-color="${c.accentFill}" stop-opacity="${light ? '0.44' : '0.42'}"/>
    </radialGradient>
  </defs>
  <g clip-path="url(#${uid}-outer)">
    <rect width="${width}" height="${height}" fill="${c.deck}"/>
    ${heroArt ? `<use href="#${uid}-art" y="0"/>` : `<rect width="640" height="350" fill="${c.bg}"/>`}
    <rect width="640" height="350" fill="url(#${uid}-bhgrad)"/>
    <rect width="640" height="350" fill="url(#${uid}-bgrad)"/>
    <g class="hex-f1">
      ${avatarNode}
      <rect x="24" y="26" width="68" height="68" rx="18" fill="none" stroke="${c.accent}" stroke-opacity="0.82" stroke-width="1.8"/>
      ${txt(104, 46, shortText(name, 11), Array.from(name).length > 8 ? 19 : 22, c.text, 800)}
      ${txt(104, 65, `#${profile.tag || '—'} · ${region}`, 11, c.sub, 600, 'class="mono"')}
      <rect x="104" y="73" width="${queuePillW}" height="21" rx="10.5" fill="${c.badgeFill}" fill-opacity="${c.badgeOpacity}" stroke="${c.accent}" stroke-opacity="0.5" stroke-width="1"/>
      ${txt(104 + queuePillW / 2, 87, queuePillText, 9.5, c.accent, 700, 'text-anchor="middle"')}
      <path d="${lvHexOuter}" fill="${c.badgeFill}" fill-opacity="${c.badgeOpacity}" stroke="${c.accent}" stroke-width="1.5"/>
      <path d="${lvHexInner}" fill="none" stroke="${c.accent}" stroke-opacity="0.32" stroke-width="1"/>
      ${txt(lvCx, 52, 'LV', 8.5, c.muted, 700, 'class="mono" text-anchor="middle"')}
      ${txt(lvCx, 70, profile.level ?? '—', 14, c.text, 800, 'class="mono" text-anchor="middle"')}
    </g>
    <g>
      ${radarTile}
      ${gridRings}${spokes}
      <g class="hex-pop">${dataPoly}</g>
      <g>${axisLabels}</g>
    </g>
    <g class="hex-f2">${rightTop}</g>
    <g class="hex-f3">
      ${statsTile}
      ${stats?.count
        ? `${txt(304, 282, `${stats.winRate}%`, 32, c.text, 800, 'class="mono" data-stat="recent-win-rate"')}${txt(394, 263, 'KDA', 9, c.muted, 700)}${txt(394, 282, stats.kda, 20, c.win, 800, 'class="mono" data-stat="recent-kda"')}${txt(304, 299, `${stats.wins}W ${stats.losses}L`, 10, c.muted, 600, 'class="mono"')}${topAvatars}${barStrip}`
        : `${txt(304, 282, '—', 28, c.muted, 700, 'class="mono" data-stat="recent-win-rate"')}${txt(394, 282, '—', 20, c.muted, 700, 'class="mono" data-stat="recent-kda"')}`}
    </g>
  </g>${outerRim}
</svg>`;
}

export function renderCard(snapshot: Snapshot | null, options: RenderOptions = {}): string {
  const mini = options.layout === 'compact';
  if (!mini && options.style === 'hex') return renderHexCard(snapshot, options);
  const width = mini ? 420 : 640;
  const height = mini ? 120 : 350;
  const light = options.theme === 'light';
  const bgKey = THEMES[options.background] ? options.background : 'auto';
  const mood = THEMES[bgKey];
  const uid = `${light ? 'l' : 'd'}${mini ? 'm' : 'w'}`;

  const palette = light
    ? {
        base: mood.lightBase,
        text: '#14111f',
        subtext: '#3f3952',
        muted: '#5e5673',
        accent: mood.accentDeep,
        win: '#059669',
        loss: '#e11d48',
        lpSolo: '#047857',
        lpFlex: '#0284c7',
        divider: '#14111f',
        dividerOpacity: '0.1',
        glassTop: '#ffffff',
        glassTopOpacity: '0.78',
        glassBot: '#f8fafc',
        glassBotOpacity: '0.66',
        pillTopOpacity: '0.82',
        pillBotOpacity: '0.70',
        edgeTop: '#ffffff',
        edgeTopOpacity: '0.92',
        edgeBot: '#cbd5e1',
        edgeBotOpacity: '0.45',
        shadowOpacity: '0.1'
      }
    : {
        base: mood.darkBase,
        text: '#f8fafc',
        subtext: '#cbd5e1',
        muted: '#94a3b8',
        accent: mood.accent,
        win: '#34d399',
        loss: '#fb7185',
        lpSolo: '#6ee7b7',
        lpFlex: '#7dd3fc',
        divider: '#ffffff',
        dividerOpacity: '0.12',
        glassTop: '#161424',
        glassTopOpacity: '0.62',
        glassBot: '#0e0d18',
        glassBotOpacity: '0.48',
        pillTopOpacity: '0.66',
        pillBotOpacity: '0.52',
        edgeTop: '#ffffff',
        edgeTopOpacity: '0.28',
        edgeBot: '#ffffff',
        edgeBotOpacity: '0.08',
        shadowOpacity: '0.32'
      };

  const profile = (snapshot?.profile || options.player || { name: '英雄联盟', tag: '', region: '国服' }) as RenderPlayer;
  const name = profile.name || '英雄联盟';
  const region = regionName(profile.region);
  const allGames = snapshot?.history?.games || [];
  const selection = selectHistory(allGames, options.queue || 'all');
  const queueGames = selection.games;
  const recentWindow = queueGames.slice(0, 20);
  const available = snapshot?.history && snapshot.history.status !== 'unavailable';
  const stats = available ? statistics(recentWindow) : null;
  const latest = recentWindow[0];
  const solo = snapshot?.ranked?.solo;
  const flex = snapshot?.ranked?.flex;
  const focusedRank = selection.id === 'solo' || selection.id === 'flex';
  const bothRanks = selection.id === 'all' || selection.id === 'ranked';
  const selectedRank = selection.id === 'flex' ? flex : solo;

  const syncedDesc = options.demo
    ? '演示资料'
    : snapshot
      ? `最近同步 ${formatDate(snapshot.syncedAt)}`
      : '等待首次更新';
  const scopeLabel = selection.id === 'all' ? '近期战绩' : selection.label;
  const scope = `${selection.label} · ${stats?.count ?? 0}场`;

  const txt = (x: number | string, y: number | string, content: unknown, size = 12, color = palette.text, weight = 400, attrs = '') =>
    `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}" ${attrs}>${escape(content)}</text>`;

  const embedded = new Map<string, { id: string; href: string; aspect: string }>();
  const image = (href: string | null | undefined, x: number, y: number, w: number, h = w, attrs = '', aspect = 'xMidYMid meet') => {
    if (!href) return '';
    const key = `${aspect}|${href}`;
    if (!embedded.has(key)) embedded.set(key, { id: `${uid}-img-${embedded.size}`, href, aspect });
    return `<g ${attrs}><svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="0 0 1 1"><use href="#${embedded.get(key)!.id}"/></svg></g>`;
  };

  const champIcon = (id: number): string | undefined => snapshot?.assets?.champions?.[id] || options.championIcons?.[id];
  const champLabel = (id: number, fallback?: string): string => options.championNames?.[id] || fallback || `英雄 ${id}`;
  const emblem = (rank: RankedEntry | null | undefined, x: number, y: number, size: number): string => image(rank?.tier ? options.rankedEmblems?.[rank.tier] : undefined, x, y, size, size, 'class="rank-crest"');
  const avatar = snapshot?.assets?.profileIcon;
  const heroArt = options.art || snapshot?.assets?.backgroundArt || null;
  const animation = motionLayers(options.motion || 'subtle', { mini, light, accent: mood.accent, uid });

  const artDef = heroArt ? `<image id="${uid}-art" width="640" height="385" href="${heroArt}" preserveAspectRatio="xMidYMid slice"/>` : '';
  const artTransform = mini ? `transform="scale(0.65625)"` : '';
  const artNode = heroArt
    ? `<g ${artTransform}><use href="#${uid}-art" y="${mini ? -48 : mood.artY}"/></g>`
    : `<rect width="${width}" height="${height}" fill="${palette.base}"/>`;

  const glassClips: string[] = [];
  const glassBox = (id: string, x: number, y: number, w: number, h: number, rx: number, pill = false) => {
    const cid = `${uid}-${id}`;
    glassClips.push(`<clipPath id="${cid}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}"/></clipPath>`);
    return `<g>`
      + (heroArt ? `<g clip-path="url(#${cid})"><use href="#${uid}-blur"/></g>` : '')
      + `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="url(#${uid}-${pill ? 'gpill' : 'gpanel'})" stroke="url(#${uid}-gedge)" stroke-width="1"/>`
      + `</g>`;
  };

  let body;
  let extraClips = '';

  if (mini) {
    extraClips = `<clipPath id="m-ava"><circle cx="42" cy="52" r="24"/></clipPath>`
      + Array.from({ length: 5 }, (_, i) => `<clipPath id="m-r-${i}"><rect x="${250 + i * 30}" y="76" width="24" height="24" rx="6"/></clipPath>`).join('');

    const rightTop = bothRanks
      ? ([
          [solo, '单双排', 18, palette.lpSolo],
          [flex, '灵活排位', 44, palette.lpFlex]
        ] as Array<[RankedEntry | null, string, number, string]>).map(([rank, label, y, lpColor]) => `<g><title>${label}</title>${emblem(rank, 246, y - 2, 24)}${txt(275, y + 14, rankName(rank), 12.5, palette.text, 700)}${txt(400, y + 14, rank?.leaguePoints != null ? `${rank.leaguePoints} LP` : '—', 10, lpColor, 600, 'class="mono" text-anchor="end"')}</g>`).join('')
      : focusedRank
        ? `${emblem(selectedRank, 248, 17, 46)}${txt(300, 38, rankName(selectedRank), (TIERS[selectedRank?.tier] || '').length > 3 ? 13 : 17, palette.text, 700)}${txt(300, 56, selectedRank?.leaguePoints != null ? `${selectedRank.leaguePoints} LP` : '—', 10.5, palette.accent, 600, 'class="mono"')}`
        : `${txt(250, 37, selection.label, 14.5, palette.text, 700)}${txt(250, 56, stats?.count ? `${stats.winRate}% · KDA ${stats.kda}` : '—', 10.5, palette.accent, 600, 'class="mono"')}`;

    const recent5 = recentWindow.slice(0, 5).map((g, i) => {
      const x = 250 + i * 30;
      const ic = champIcon(g.championId);
      const stroke = g.won ? palette.win : palette.loss;
      return `<g><title>${escape(`${champLabel(g.championId, g.championName)} · ${g.won ? '胜利' : '失败'} · ${g.kills}/${g.deaths}/${g.assists}`)}</title>${ic ? image(ic, x, 76, 24, 24, `clip-path="url(#m-r-${i})"`, 'xMidYMid slice') : `<rect x="${x}" y="76" width="24" height="24" rx="6" fill="${palette.base}" fill-opacity="0.5"/>${txt(x + 12, 92, g.won ? '胜' : '负', 10, stroke, 700, 'text-anchor="middle"')}`}<rect x="${x}" y="76" width="24" height="24" rx="6" fill="none" stroke="${stroke}" stroke-width="1.4"/></g>`;
    }).join('');

    const leftPill = glassBox('g-m-left', 12, 16, 214, 88, 16, true);
    const rightTray = glassBox('g-m-right', 236, 10, 174, 100, 14, false);

    body = `
      ${artNode}
      <rect width="${width}" height="${height}" fill="url(#${uid}-sh)"/>
      <rect width="${width}" height="${height}" fill="url(#${uid}-sv)"/>
      ${animation.atmosphere}
      ${leftPill}
      <circle cx="42" cy="52" r="25.5" fill="none" stroke="${palette.accent}" stroke-opacity="0.72" stroke-width="1.5"/>
      ${avatar ? image(avatar, 18, 28, 48, 48, 'clip-path="url(#m-ava)"', 'xMidYMid slice') : `<circle cx="42" cy="52" r="24" fill="${palette.base}" fill-opacity="0.65"/>${txt(42, 55, '—', 10, palette.muted, 600, 'text-anchor="middle"')}`}
      <rect x="25" y="70" width="34" height="14" rx="7" fill="${palette.base}" fill-opacity="0.82" stroke="${palette.accent}" stroke-opacity="0.55" stroke-width="0.9"/>
      ${txt(42, 80, profile.level ?? '—', 8.5, palette.text, 700, 'class="mono" text-anchor="middle"')}
      ${txt(78, 46, shortText(name, 9), Array.from(name).length > 7 ? 15.5 : 18.5, palette.text, 700)}
      ${txt(78, 65, `#${profile.tag || '—'} · ${region}`, 10, palette.subtext, 500, 'class="mono"')}
      ${txt(78, 84, stats?.count ? `${stats.winRate}% 胜率 · KDA ${stats.kda}` : (snapshot ? scopeLabel : '等待同步'), 10, palette.accent, 600, 'class="mono"')}
      ${rightTray}
      ${rightTop}
      ${recent5}
      ${animation.foreground}
    `;
  } else {
    const topChamps = stats?.champions || [];
    extraClips = `<clipPath id="b-ava"><circle cx="50" cy="50" r="24"/></clipPath>`
      + `<clipPath id="b-latest"><rect x="442" y="280" width="30" height="30" rx="8"/></clipPath>`
      + [0, 1, 2].map(i => `<clipPath id="b-cs-${i}"><circle cx="${458 + i * 33}" cy="236" r="15"/></clipPath>`).join('')
      + [0, 1, 2].map(i => `<clipPath id="b-mc-${i}"><rect x="34" y="${224 + i * 32}" width="24" height="24" rx="6"/></clipPath>`).join('');

    const bento1 = bothRanks
      ? `
        ${emblem(solo, 30, 212, 42)}
        ${txt(78, 231, rankName(solo), 16, palette.text, 700)}
        ${txt(198, 230, solo?.leaguePoints != null ? `${solo.leaguePoints} LP` : '—', 11, palette.lpSolo, 600, 'class="mono" text-anchor="end"')}
        ${txt(78, 248, `单双排${seasonWinRate(solo) ? ` · ${seasonWinRate(solo)}` : ''}`, 9.5, palette.muted, 500)}
        <line x1="34" y1="263" x2="198" y2="263" stroke="${palette.divider}" stroke-opacity="${palette.dividerOpacity}"/>
        ${emblem(flex, 32, 272, 38)}
        ${txt(78, 290, rankName(flex), 15, palette.text, 700)}
        ${txt(198, 289, flex?.leaguePoints != null ? `${flex.leaguePoints} LP` : '—', 11, palette.lpFlex, 600, 'class="mono" text-anchor="end"')}
        ${txt(78, 307, `灵活排位${seasonWinRate(flex) ? ` · ${seasonWinRate(flex)}` : ''}`, 9.5, palette.muted, 500)}
      `
      : focusedRank
        ? `
          ${emblem(selectedRank, 30, 224, 62)}
          ${txt(98, 251, rankName(selectedRank), 19, palette.text, 700)}
          ${txt(98, 273, selectedRank?.leaguePoints != null ? `${selectedRank.leaguePoints} LP` : '—', 12, selection.id === 'flex' ? palette.lpFlex : palette.lpSolo, 600, 'class="mono"')}
          ${seasonRecord(selectedRank) ? txt(34, 309, seasonRecord(selectedRank), 9.5, palette.muted, 500) : ''}
        `
        : `
          ${txt(34, 217, selection.label, 10, palette.accent, 700)}
          ${topChamps.length
            ? topChamps.map((c, i) => {
                const y = 224 + i * 32;
                const cGames = recentWindow.filter(g => g.championId === c.id);
                const cWr = cGames.length ? Math.round(cGames.filter(g => g.won).length / cGames.length * 100) : 0;
                const ic = champIcon(c.id);
                return `${ic ? image(ic, 34, y, 24, 24, `clip-path="url(#b-mc-${i})"`, 'xMidYMid slice') : `<rect x="34" y="${y}" width="24" height="24" rx="6" fill="${palette.base}" fill-opacity="0.4"/>`}${txt(66, y + 11, shortText(champLabel(c.id, c.name), 7), 11, palette.text, 600)}${txt(66, y + 22, `${c.count}场 · ${cWr}%`, 9.5, palette.muted, 500, 'class="mono"')}`;
              }).join('')
            : txt(34, 266, '—', 16, palette.muted, 600)}
        `;

    const sparkGames = recentWindow.slice(0, 16);
    const spark = sparkGames.map((g, i) => {
      const x = 238 + i * 10.3;
      return `<rect x="${x.toFixed(1)}" y="302" width="7.2" height="8" rx="2.5" fill="${g.won ? palette.win : palette.loss}" fill-opacity="${g.won ? '0.92' : '0.36'}"><title>${escape(`${i + 1}：${champLabel(g.championId, g.championName)} · ${g.won ? '胜利' : '失败'} · ${modeName(g)}`)}</title></rect>`;
    }).join('');

    const bento2 = `
      ${txt(238, 220, scopeLabel, 10, palette.accent, 700)}
      ${stats?.count ? txt(402, 220, `${stats.wins}W ${stats.losses}L`, 10, palette.subtext, 600, 'class="mono" text-anchor="end"') : ''}
      ${stats?.count
        ? `${txt(238, 268, `${stats.winRate}%`, 34, palette.text, 800, 'class="mono" data-stat="recent-win-rate"')}${txt(336, 245, 'KDA', 9.5, palette.muted, 600)}${txt(336, 268, stats.kda, 22, palette.win, 700, 'class="mono" data-stat="recent-kda"')}${spark}`
        : `${txt(238, 268, '—', 30, palette.muted, 700, 'class="mono" data-stat="recent-win-rate"')}${txt(336, 268, '—', 22, palette.muted, 700, 'class="mono" data-stat="recent-kda"')}`}
    `;

    const champStack = topChamps.map((c, i) => {
      const x = 443 + i * 33;
      const ic = champIcon(c.id);
      return `<g><title>${escape(`${champLabel(c.id, c.name)} · ${c.count}场`)}</title><circle cx="${x + 15}" cy="236" r="16.5" fill="${palette.base}" fill-opacity="0.45" stroke="${palette.accent}" stroke-opacity="0.55" stroke-width="1.2"/>${ic ? image(ic, x, 221, 30, 30, `clip-path="url(#b-cs-${i})"`, 'xMidYMid slice') : txt(x + 15, 240, '?', 10, palette.muted, 600, 'text-anchor="middle"')}</g>`;
    }).join('');

    const bento3 = `
      ${topChamps.length
        ? `${champStack}${txt(548, 234, shortText(champLabel(topChamps[0].id, topChamps[0].name), 4), 11, palette.text, 700)}${txt(548, 249, `${topChamps[0].count}场`, 9.5, palette.muted, 600, 'class="mono"')}`
        : txt(444, 240, '—', 14, palette.muted, 600)}
      <line x1="442" y1="266" x2="606" y2="266" stroke="${palette.divider}" stroke-opacity="${palette.dividerOpacity}"/>
      ${latest
        ? `${champIcon(latest.championId) ? image(champIcon(latest.championId), 442, 280, 30, 30, 'clip-path="url(#b-latest)"', 'xMidYMid slice') : `<rect x="442" y="280" width="30" height="30" rx="8" fill="${palette.base}" fill-opacity="0.4"/>`}<rect x="442" y="280" width="30" height="30" rx="8" fill="none" stroke="${latest.won ? palette.win : palette.loss}" stroke-width="1.5"/>${txt(481, 293, `${latest.kills}/${latest.deaths}/${latest.assists}`, 13.5, latest.won ? palette.win : palette.loss, 700, 'class="mono"')}${txt(481, 309, selection.id === 'all' ? modeName(latest) : (latest.won ? '胜' : '负'), 10, palette.subtext, 500)}`
        : txt(444, 298, '—', 14, palette.muted, 600)}
    `;

    const pillWidth = Math.min(300, Math.max(212, 102 + Array.from(name).length * 19));
    const lvText = `LV.${profile.level ?? '—'}`;
    const lvWidth = Math.max(66, 26 + lvText.length * 7);

    const idPill = glassBox('g-id', 20, 20, pillWidth, 60, 30, true);
    const lvPill = glassBox('g-lv', width - 20 - lvWidth, 24, lvWidth, 28, 14, true);
    const card1 = glassBox('g-c1', 20, 198, 192, 132, 16, false);
    const card2 = glassBox('g-c2', 224, 198, 192, 132, 16, false);
    const card3 = glassBox('g-c3', 428, 198, 192, 132, 16, false);

    body = `
      ${artNode}
      <rect width="${width}" height="${height}" fill="url(#${uid}-sh)"/>
      <rect width="${width}" height="${height}" fill="url(#${uid}-sv)"/>
      ${animation.atmosphere}
      ${idPill}
      <circle cx="50" cy="50" r="25.5" fill="none" stroke="${palette.accent}" stroke-opacity="0.72" stroke-width="1.5"/>
      ${avatar ? image(avatar, 26, 26, 48, 48, 'clip-path="url(#b-ava)"', 'xMidYMid slice') : `<circle cx="50" cy="50" r="24" fill="${palette.base}" fill-opacity="0.65"/>${txt(50, 54, '—', 10, palette.muted, 600, 'text-anchor="middle"')}`}
      ${txt(86, 47, shortText(name, 10), Array.from(name).length > 8 ? 16.5 : 20, palette.text, 700)}
      ${txt(86, 65, `#${profile.tag || '—'} · ${region}`, 10.5, palette.subtext, 600, 'class="mono"')}
      ${lvPill}
      ${txt(width - 20 - lvWidth / 2, 42, lvText, 11, palette.text, 700, 'class="mono" text-anchor="middle"')}
      ${card1}${bento1}
      ${card2}${bento2}
      ${card3}${bento3}
      ${animation.foreground}
    `;
  }

  const imagesDef = [...embedded.values()].map(({ id, href, aspect }) =>
    `<image id="${id}" width="1" height="1" href="${href}" preserveAspectRatio="${aspect}"/>`
  ).join('');
  const fontRule = options.font ? `@font-face{font-family:CardNum;src:url(${options.font}) format('woff2');font-weight:400 800;}` : '';

  const scrimV = light
    ? `<linearGradient id="${uid}-sv" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${mood.lightBase}" stop-opacity="0.10"/><stop offset="48%" stop-color="${mood.lightBase}" stop-opacity="0.18"/><stop offset="100%" stop-color="${mood.lightBase}" stop-opacity="0.44"/></linearGradient>`
    : `<linearGradient id="${uid}-sv" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${mood.darkBase}" stop-opacity="0.16"/><stop offset="50%" stop-color="${mood.darkBase}" stop-opacity="0.18"/><stop offset="100%" stop-color="${mood.darkBase}" stop-opacity="0.64"/></linearGradient>`;

  const scrimH = light
    ? `<linearGradient id="${uid}-sh" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${mood.lightBase}" stop-opacity="${mini ? '0.32' : '0.12'}"/><stop offset="55%" stop-color="${mood.lightBase}" stop-opacity="0.04"/><stop offset="100%" stop-color="${mood.lightBase}" stop-opacity="0.02"/></linearGradient>`
    : `<linearGradient id="${uid}-sh" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${mood.darkBase}" stop-opacity="${mini ? '0.52' : '0.32'}"/><stop offset="55%" stop-color="${mood.darkBase}" stop-opacity="0.12"/><stop offset="100%" stop-color="${mood.darkBase}" stop-opacity="0.06"/></linearGradient>`;

  const blurredDef = heroArt
    ? `<filter id="${uid}-frost" x="-8%" y="-8%" width="116%" height="116%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="14"/></filter><g id="${uid}-blur" filter="url(#${uid}-frost)">${artNode}</g>`
    : '';
  const outerRadius = parseOuterRadius(options.radius, mini ? 16 : 20);
  const outerRim = outerRadius > 0
    ? `\n  <rect x="0.75" y="0.75" width="${width - 1.5}" height="${height - 1.5}" rx="${Math.max(0, outerRadius - 0.75)}" fill="none" stroke="url(#${uid}-rim)" stroke-width="1.2"/>`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title desc" data-queue="${selection.id}">
  <title id="title">${escape(name)} · League of Legends</title>
  <desc id="desc">${escape(`${name}（${region}），${scope}，${syncedDesc}。`)}</desc>
  <style>${fontRule}text{font-family:"Segoe UI Variable","PingFang SC","Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif;font-variant-numeric:tabular-nums}.mono{font-family:CardNum,"Segoe UI Variable","PingFang SC","Microsoft YaHei UI",monospace}image{image-rendering:auto}</style>${animation.style}
  <defs>
    ${artDef}${blurredDef}${imagesDef}
    <clipPath id="${uid}-outer"><rect width="${width}" height="${height}" rx="${outerRadius}"/></clipPath>
    ${glassClips.join('')}${extraClips}
    ${scrimV}${scrimH}
    <linearGradient id="${uid}-gpanel" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${palette.glassTop}" stop-opacity="${palette.glassTopOpacity}"/><stop offset="100%" stop-color="${palette.glassBot}" stop-opacity="${palette.glassBotOpacity}"/></linearGradient>
    <linearGradient id="${uid}-gpill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${palette.glassTop}" stop-opacity="${palette.pillTopOpacity}"/><stop offset="100%" stop-color="${palette.glassBot}" stop-opacity="${palette.pillBotOpacity}"/></linearGradient>
    <linearGradient id="${uid}-gedge" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${palette.edgeTop}" stop-opacity="${palette.edgeTopOpacity}"/><stop offset="100%" stop-color="${palette.edgeBot}" stop-opacity="${palette.edgeBotOpacity}"/></linearGradient>
    <linearGradient id="${uid}-rim" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${light ? '#ffffff' : mood.accent}" stop-opacity="${light ? '0.72' : '0.45'}"/><stop offset="50%" stop-color="${mood.secondary}" stop-opacity="${light ? '0.24' : '0.2'}"/><stop offset="100%" stop-color="${light ? '#14111f' : mood.accent}" stop-opacity="${light ? '0.16' : '0.35'}"/></linearGradient>
  </defs>
  <g clip-path="url(#${uid}-outer)">
    <rect width="${width}" height="${height}" fill="${palette.base}"/>
    ${body}
  </g>${outerRim}
</svg>`;
}



