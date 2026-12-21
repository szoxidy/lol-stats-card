// 纯 CSS 柔光动效：只保留平滑玻璃扫光与微弱氛围呼吸，不依赖脚本，尊重减少动画偏好。
export function motionLayers(mode = 'subtle', { mini = false, light = false, accent = '#fdba74', uid = 'm' } = {}) {
  const selected = mode === 'static' ? 'static' : 'subtle';
  if (selected === 'static') return { style: '', atmosphere: '', foreground: '' };

  const width = mini ? 420 : 640;
  const height = mini ? 120 : 350;
  const sheenOpacity = light ? '0.26' : '0.11';

  const style = `<style>
    @keyframes sheen{0%{transform:translateX(-140%) skewX(-18deg)}45%,100%{transform:translateX(260%) skewX(-18deg)}}
    @keyframes aura{0%,100%{opacity:.14}50%{opacity:.26}}
    .glass-sheen{animation:sheen 11s cubic-bezier(.4,0,.2,1) infinite;transform-box:fill-box}
    .glass-aura{animation:aura 9s ease-in-out infinite}
    @media(prefers-reduced-motion:reduce){.glass-sheen,.glass-aura{animation:none!important}.glass-sheen{opacity:0}}
  </style>`;

  return {
    style,
    atmosphere: `<defs><radialGradient id="${uid}-aura"><stop stop-color="${accent}" stop-opacity=".34"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient><linearGradient id="${uid}-sheen" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#ffffff" stop-opacity="0"/><stop offset="50%" stop-color="#ffffff" stop-opacity="${sheenOpacity}"/><stop offset="100%" stop-color="#ffffff" stop-opacity="0"/></linearGradient></defs><ellipse class="glass-aura" cx="${mini ? 320 : 470}" cy="${mini ? 48 : 96}" rx="${mini ? 96 : 170}" ry="${mini ? 50 : 90}" fill="url(#${uid}-aura)"/>`,
    foreground: `<rect class="glass-sheen" x="0" y="0" width="${Math.round(width * 0.42)}" height="${height}" fill="url(#${uid}-sheen)" pointer-events="none"/>`
  };
}

