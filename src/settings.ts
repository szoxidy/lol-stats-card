import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PlayerConfig } from './types.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function readPlayerConfig(file = path.join(root, 'config/player.json')): Promise<PlayerConfig> {
  let contents;
  try { contents = await readFile(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    contents = await readFile(path.join(root, 'config/player.example.json'), 'utf8');
  }
  return JSON.parse(contents) as PlayerConfig;
}

