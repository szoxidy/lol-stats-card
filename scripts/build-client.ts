import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceFile = path.join(root, 'src/client/app.ts');
const outputFile = path.join(root, 'public/app.js');
const source = await readFile(sourceFile, 'utf8');
const output = stripTypeScriptTypes(source, { mode: 'strip' });
await writeFile(outputFile, `${output.trimEnd()}\n`, 'utf8');
console.log(`客户端脚本已生成：${path.relative(root, outputFile)}`);
