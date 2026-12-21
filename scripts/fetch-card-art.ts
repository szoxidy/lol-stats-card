// @ts-nocheck
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { root } from '../src/collector.ts';
import { encodeWebp } from '../src/image.ts';

const directory = path.join(root, 'assets/art');
await mkdir(directory, { recursive: true });
const sources = { 'miss-fortune': 'MissFortune_16', ahri: 'Ahri_0', yasuo: 'Yasuo_0', jinx: 'Jinx_0' };
const manifest = [];
const sourcesFile = path.join(directory, 'sources.json');
const previous = existsSync(sourcesFile) ? JSON.parse(await readFile(sourcesFile, 'utf8')) : [];
for (const [key, name] of Object.entries(sources)) {
  const url = `https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${name}.jpg`;
  const cached = path.join(root, 'output/asset-sources/miss-fortune-gun-goddess.jpg');
  const file = key === 'miss-fortune' && existsSync(cached) ? cached : path.join(directory, `${key}.jpg`);
  let bytes;
  try { bytes = await readFile(file); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const response = await fetch(url, { signal: AbortSignal.timeout(25000) });
    if (!response.ok) throw new Error(`原画获取失败：${key} / ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (bytes[0] !== 255 || bytes[1] !== 216) throw new Error('原画格式无效。');
    await writeFile(file, bytes);
  }
  const webp = await encodeWebp(bytes, 'preset');
  if (!webp) throw new Error('请安装 cwebp 或支持 libwebp 的 FFmpeg 后重新生成原画。');
  await writeFile(path.join(directory, `${key}.webp`), webp);
  manifest.push({ ...previous.find(item => item.key === key), key, source: url, bytes: webp.length, sha256: createHash('sha256').update(webp).digest('hex') });
}
await writeFile(sourcesFile, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify(manifest.map(({ key, bytes }) => ({ key, bytes }))));




