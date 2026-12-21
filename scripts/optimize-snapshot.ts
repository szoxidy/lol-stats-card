// @ts-nocheck
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { dataFile, writeSnapshotFile } from '../src/collector.ts';
import { optimizeImage } from '../src/image.ts';
import { validateSnapshot } from '../src/model.ts';

const bytes = uri => uri ? Buffer.byteLength(uri.split(',')[1], 'base64') : 0;

async function main() {
  const { values } = parseArgs({ options: {
    file: { type: 'string', default: dataFile() },
    apply: { type: 'boolean' },
    'dry-run': { type: 'boolean' }
  } });
  if (values.apply && values['dry-run']) throw new Error('请只选择 --apply 或 --dry-run。');

  const original = await readFile(values.file, 'utf8');
  const snapshot = JSON.parse(original);
  const { assets } = validateSnapshot(snapshot);
  let savedBytes = 0;
  for (const field of ['backgroundArt', 'profileIcon']) {
    const before = assets[field];
    const after = await optimizeImage(before, field);
    console.log(field, bytes(before), 'B →', bytes(after), 'B');
    if (before === after) continue;
    snapshot.assets[field] = after;
    savedBytes += bytes(before) - bytes(after);
  }

  if (values.apply && savedBytes) {
    // 只改原文件的两项图片，避免重建旧快照时增删其他字段。
    await writeSnapshotFile(snapshot, values.file, original);
  }
  console.log(values.apply ? '--apply' : '--dry-run', '图片节省', savedBytes, 'B');
}

main().catch(error => {
  console.error(error instanceof SyntaxError ? '快照 JSON 无效。' : error.message);
  process.exitCode = 1;
});




