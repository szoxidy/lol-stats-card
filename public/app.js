const $ = selector => document.querySelector(selector);
const REGIONS = { HN1: '艾欧尼亚', KR: '韩服', NA1: '美服', JP1: '日服', TW2: '台服', EUW1: '欧西', EUN1: '欧北', OC1: '大洋洲' };
let theme = 'light';
let state = null;

const setStatus = (message, error = false) => {
  $('#status').textContent = message;
  $('#status').classList.toggle('error', error);
};

function updateCard() {
  const previewRevision = Date.now().toString(36);
  const [layout, style = 'glass'] = $('#layout').value.split(':');
  const wide = layout === 'wide';
  const params = new URLSearchParams({
    layout,
    style,
    theme,
    background: $('#background').value,
    motion: $('#motion').value,
    queue: $('#queue').value
  });
  const address = new URL(`/card.svg?${params}`, location.origin).href;
  const markdown = `![英雄联盟个人卡片](${address})`;

  $('.card-stage').setAttribute('aria-busy', 'true');
  $('#card').src = `${address}&v=${encodeURIComponent(state?.current?.syncedAt || 'initial')}&preview=${previewRevision}`;
  $('#card').classList.toggle('wide', wide);
  $('.card-stage').classList.toggle('compact', !wide);
  $('#card').width = wide ? 640 : 420;
  $('#card').height = wide ? 350 : 120;
  $('#download').href = `${address}&download=1`;
  $('#embed-code').textContent = markdown;
  $('#dimensions').textContent = wide ? '640 × 350' : '420 × 120';
  $('#motion-label').textContent = $('#motion').selectedOptions[0].textContent;
  $('#copy').dataset.address = address;
  $('#copy-md').dataset.markdown = markdown;
}

async function load() {
  try {
    const response = await fetch('/api/profile');
    if (!response.ok) throw new Error('资料读取失败，请刷新页面后重试。');
    state = await response.json();
    const champGroup = $('#all-champions');
    const ownedGroup = $('#owned-skins');
    if (champGroup && !champGroup.children.length) {
      fetch('/api/champions').then(r => r.ok ? r.json() : null).then(data => {
        if (ownedGroup && Array.isArray(data?.ownedSkins) && data.ownedSkins.length) {
          ownedGroup.hidden = false;
          ownedGroup.label = `我拥有的皮肤 (${data.ownedSkins.length})`;
          const ownedFrag = document.createDocumentFragment();
          for (const skin of data.ownedSkins) {
            const opt = document.createElement('option');
            opt.value = skin.value;
            opt.textContent = skin.name;
            ownedFrag.appendChild(opt);
          }
          ownedGroup.appendChild(ownedFrag);
        }
        if (!Array.isArray(data?.champions)) return;
        const frag = document.createDocumentFragment();
        for (const c of data.champions) {
          const opt = document.createElement('option');
          opt.value = `champ:${c.key}_0`;
          opt.textContent = `${c.title} · ${c.name}`;
          frag.appendChild(opt);
        }
        champGroup.appendChild(frag);
      }).catch(() => {});
    }
    const player = state.current.profile || state.player;
    $('#player-name').textContent = `${player.name}${player.tag ? `#${player.tag}` : ''}`;
    $('#player-region').textContent = REGIONS[player.region] || player.region || '国服';
    $('.local-label').textContent = `${state.region}预览`;

    const pill = $('#source-pill');
    const auto = state.dataSource?.automatic === true;
    const hasData = Boolean(state.current.profile);
    pill.textContent = auto ? '自动更新已开启' : hasData ? '已保存快照' : '等待首次同步';
    pill.classList.toggle('ready', auto || hasData);

    if (auto) {
      setStatus('已接通远端自动更新。卡片将按服务周期刷新，主页固定链接自动生效。');
    } else if (hasData) {
      setStatus('正在展示最新快照。启动后台静默同步器（pnpm watch:client）后，每打完一局将自动推送更新。');
    } else {
      setStatus('账号配置已读取，当前尚无战绩快照。外服可配置 RIOT_API_KEY 自动拉取，国服可运行静默同步器自动推送。');
    }
    updateCard();
  } catch (error) {
    setStatus(error.message, true);
    updateCard();
  }
}

for (const id of ['#layout', '#background', '#queue', '#motion']) {
  $(id).addEventListener('change', updateCard);
}
$('#card').addEventListener('load', () => $('.card-stage').setAttribute('aria-busy', 'false'));
$('#card').addEventListener('error', () => {
  $('.card-stage').setAttribute('aria-busy', 'false');
  setStatus('卡片未能加载，请点击“刷新预览”重试。', true);
});
document.querySelectorAll('[data-theme]').forEach(button => button.addEventListener('click', () => {
  theme = button.dataset.theme;
  document.querySelectorAll('[data-theme]').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
  updateCard();
}));
$('#copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#copy').dataset.address);
    setStatus('图片地址已复制。部署到公网后，直接嵌入主页即可自动跟随快照刷新。');
  } catch {
    setStatus('浏览器未允许复制，请从下方代码块手动复制。', true);
  }
});
$('#copy-md').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#copy-md').dataset.markdown);
    setStatus('Markdown 嵌入代码已复制。');
  } catch {
    setStatus('浏览器未允许复制，请从下方代码块手动复制。', true);
  }
});
$('#refresh').addEventListener('click', async () => {
  const button = $('#refresh');
  button.disabled = true;
  try { await load(); }
  finally { button.disabled = false; }
});

load();
