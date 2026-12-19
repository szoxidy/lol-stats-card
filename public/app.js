const $ = selector => document.querySelector(selector);
const $$ = selector => Array.from(document.querySelectorAll(selector));

const REGIONS = {
  HN1: '艾欧尼亚', KR: '韩服', JP1: '日服', NA1: '美服',
  EUW1: '欧西', EUN1: '欧北', TW2: '台服', SG2: '新加坡',
  OC1: '大洋洲', BR1: '巴西', LA1: '拉美北', LA2: '拉美南',
  TR1: '土耳其', RU: '俄服', VN2: '越南', TH2: '泰国', PH2: '菲律宾'
};

const ui = {
  mode: 'host',
  layout: 'wide:hex',
  theme: 'dark',
  radius: '20',
  motion: 'subtle',
  queue: 'ranked',
  background: 'auto',
  embedFormat: 'url',
  lookup: null
};

let state = null;
let copyTimer = null;

function setStatus(message, error = false) {
  const el = $('#status');
  el.textContent = message;
  el.classList.toggle('error', error);
}

function resetCopyFeedback() {
  window.clearTimeout(copyTimer);
  copyTimer = null;
  const button = $('#copy-embed');
  button.textContent = '复制代码';
  button.classList.remove('copied');
}

function buildCardUrl() {
  const [layout, style = 'glass'] = ui.layout.split(':');
  const params = new URLSearchParams({
    layout,
    style,
    theme: ui.theme,
    queue: ui.queue
  });
  if (ui.background !== 'auto') params.set('background', ui.background);
  if (ui.motion !== 'subtle') params.set('motion', ui.motion);
  if (ui.radius === '0') params.set('radius', '0');
  if (ui.mode === 'lookup' && ui.lookup) {
    params.set('region', ui.lookup.region);
    params.set('name', ui.lookup.name);
    params.set('tag', ui.lookup.tag);
  }
  return new URL(`/card.svg?${params}`, location.origin).href;
}

function formatEmbed(url) {
  if (ui.embedFormat === 'md') return `![League of Legends Stats Card](${url})`;
  if (ui.embedFormat === 'html') return `<img src="${url}" alt="League of Legends Stats Card" width="${ui.layout.startsWith('compact') ? 420 : 640}" height="${ui.layout.startsWith('compact') ? 120 : 350}" loading="lazy" />`;
  return url;
}

function syncAmbient() {
  const bg = ui.background;
  document.body.dataset.accent = ['miss-fortune', 'ahri', 'yasuo', 'jinx'].includes(bg) ? bg : 'auto';
}

function updateCard() {
  resetCopyFeedback();
  const [layout] = ui.layout.split(':');
  const wide = layout === 'wide';
  const address = buildCardUrl();
  const embedText = formatEmbed(address);
  const previewStamp = Date.now().toString(36);
  const version = ui.mode === 'lookup' ? previewStamp : (state?.current?.syncedAt || 'initial');

  syncAmbient();
  $('#card-stage').setAttribute('aria-busy', 'true');
  $('#card-stage').classList.toggle('compact', !wide);

  const img = $('#card');
  img.classList.toggle('wide', wide);
  img.width = wide ? 640 : 420;
  img.height = wide ? 350 : 120;
  img.src = `${address}&v=${encodeURIComponent(version)}`;

  $('#download').href = `${address}&download=1`;
  $('#embed-code').textContent = embedText;
  $('#copy-embed').dataset.text = embedText;
  $('#dimensions').textContent = wide ? '640 × 350' : '420 × 120';
  $('#motion-label').textContent = ui.motion === 'subtle' ? '柔光动效' : '静态渲染';

  if (ui.mode === 'lookup' && ui.lookup) {
    $('#player-name').textContent = `${ui.lookup.name}#${ui.lookup.tag}`;
    $('#player-region').textContent = REGIONS[ui.lookup.region] || ui.lookup.region;
    $('#node-label').textContent = '外服在线查询';
  } else if (state) {
    const player = state.current?.profile || state.player || {};
    $('#player-name').textContent = `${player.name || '等待同步'}${player.tag ? `#${player.tag}` : ''}`;
    $('#player-region').textContent = REGIONS[player.region] || player.region || '';
    $('#node-label').textContent = state.region ? `${state.region}节点` : '';
  }
}

function applyMode(nextMode) {
  ui.mode = nextMode;
  $$('.mode-tab').forEach(btn => btn.setAttribute('aria-selected', String(btn.dataset.mode === nextMode)));
  $('#lookup-form').hidden = nextMode !== 'lookup';

  if (nextMode === 'lookup') {
    const enabled = state?.publicLookup === true;
    const hint = $('#lookup-hint');
    $('#lookup-submit').disabled = !enabled;
    if (!enabled) {
      hint.textContent = '当前站点未配置 RIOT_API_KEY，暂未开启外服在线查询；自托管部署时在环境变量填入 RIOT_API_KEY 即可开启。';
      hint.classList.add('warn');
    } else {
      hint.textContent = '输入任意海外服 Riot ID 即可实时生成并复制专属嵌入链接（缓存 15 分钟，不覆盖站长卡片）。';
      hint.classList.remove('warn');
    }
  }
  updateCard();
}

async function loadChampions() {
  const champGroup = $('#all-champions');
  const ownedGroup = $('#owned-skins');
  if (!champGroup || champGroup.children.length) return;
  try {
    const res = await fetch('/api/champions');
    if (!res.ok) return;
    const data = await res.json();
    if (ownedGroup && Array.isArray(data?.ownedSkins) && data.ownedSkins.length) {
      ownedGroup.hidden = false;
      ownedGroup.label = `已拥有皮肤 (${data.ownedSkins.length})`;
      const frag = document.createDocumentFragment();
      for (const skin of data.ownedSkins) {
        const opt = document.createElement('option');
        opt.value = skin.value;
        opt.textContent = skin.name;
        frag.appendChild(opt);
      }
      ownedGroup.appendChild(frag);
    }
    if (Array.isArray(data?.champions)) {
      const frag = document.createDocumentFragment();
      for (const c of data.champions) {
        const opt = document.createElement('option');
        opt.value = `champ:${c.key}_0`;
        opt.textContent = `${c.title} · ${c.name}`;
        frag.appendChild(opt);
      }
      champGroup.appendChild(frag);
    }
  } catch { /* 非关键下拉列表失败时保留预设原画 */ }
}

async function load() {
  try {
    const response = await fetch('/api/profile');
    if (!response.ok) throw new Error('资料读取失败，请点击刷新重试。');
    state = await response.json();
    loadChampions();

    const pill = $('#source-pill');
    const auto = state.dataSource?.automatic === true;
    const hasData = Boolean(state.current?.profile);
    if (state.publicLookup) {
      pill.textContent = hasData ? '快照 + 外服查询' : '外服在线查询就绪';
      pill.classList.add('ready');
    } else if (auto) {
      pill.textContent = 'Riot 自动同步';
      pill.classList.add('ready');
    } else if (hasData) {
      pill.textContent = '快照已同步';
      pill.classList.add('ready');
    } else {
      pill.textContent = '等待首次同步';
      pill.classList.remove('ready');
    }

    if (hasData) {
      setStatus('已加载最新快照。引用固定 /card.svg 链接后，服务端收到新快照会自动更新，无需重编主页。');
    } else {
      setStatus('当前实例尚未同步战绩快照：外服可配 RIOT_API_KEY 自动拉取，国服请运行本机同步器推送。');
    }
    applyMode(ui.mode);
  } catch (error) {
    setStatus(error.message, true);
    updateCard();
  }
}

$$('.mode-tab').forEach(btn => btn.addEventListener('click', () => applyMode(btn.dataset.mode)));

function bindToggleGroup(attr, key) {
  $$(`[data-${attr}]`).forEach(btn => btn.addEventListener('click', () => {
    ui[key] = btn.dataset[attr];
    $$(`[data-${attr}]`).forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
    updateCard();
  }));
}
bindToggleGroup('layout', 'layout');
bindToggleGroup('theme', 'theme');
bindToggleGroup('radius', 'radius');
bindToggleGroup('motion', 'motion');
bindToggleGroup('queue', 'queue');

$('#background').addEventListener('change', event => {
  ui.background = event.target.value;
  updateCard();
});

$$('[data-embed]').forEach(btn => btn.addEventListener('click', () => {
  resetCopyFeedback();
  ui.embedFormat = btn.dataset.embed;
  $$('[data-embed]').forEach(b => b.setAttribute('aria-selected', String(b === btn)));
  const embedText = formatEmbed(buildCardUrl());
  $('#embed-code').textContent = embedText;
  $('#copy-embed').dataset.text = embedText;
}));

$('#lookup-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!state?.publicLookup) return;
  const region = $('#lookup-region').value;
  const name = $('#lookup-name').value.trim();
  const tag = $('#lookup-tag').value.trim().replace(/^#/, '');
  if (!name || !tag) {
    setStatus('请完整填写召唤师昵称与 Tag 标签（例如 Faker 与 KR1）。', true);
    return;
  }
  ui.lookup = { region, name, tag };
  setStatus(`正在通过 Riot API 拉取 ${name}#${tag}（${REGIONS[region] || region}）战绩…`);
  updateCard();
});

$('#card').addEventListener('load', () => {
  $('#card-stage').setAttribute('aria-busy', 'false');
  if (ui.mode === 'lookup' && ui.lookup) {
    setStatus(`已生成 ${ui.lookup.name}#${ui.lookup.tag} 的专属卡片，直接复制下方代码即可嵌入。`);
  }
});
$('#card').addEventListener('error', () => {
  $('#card-stage').setAttribute('aria-busy', 'false');
  setStatus(
    ui.mode === 'lookup'
      ? '外服查询未能返回卡片：请确认 Riot ID 与大区无误，或稍后重试。'
      : '卡片加载失败，请点击“刷新”重试。',
    true
  );
});

$('#copy-embed').addEventListener('click', async () => {
  const btn = $('#copy-embed');
  try {
    await navigator.clipboard.writeText(btn.dataset.text || '');
    btn.textContent = '已复制 ✓';
    btn.classList.add('copied');
    window.clearTimeout(copyTimer);
    copyTimer = window.setTimeout(() => {
      btn.textContent = '复制代码';
      btn.classList.remove('copied');
      copyTimer = null;
    }, 1800);
  } catch {
    setStatus('浏览器限制自动复制，请从下方代码块手动复制。', true);
  }
});

$('#refresh').addEventListener('click', async () => {
  const btn = $('#refresh');
  btn.disabled = true;
  try { await load(); }
  finally { btn.disabled = false; }
});

load();
