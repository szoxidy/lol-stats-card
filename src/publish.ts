// @ts-nocheck
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CardError, validateSnapshot } from './model.ts';
import { readSnapshot } from './collector.ts';
import type { Snapshot, SnapshotTarget } from './types.ts';

const SAFE_ERROR_CODES = new Set([
  'UNAUTHORIZED', 'SYNC_BUSY', 'BODY_TOO_LARGE', 'INVALID_JSON',
  'INVALID_SNAPSHOT', 'STALE_SNAPSHOT', 'REQUEST_FAILED',
]);

function isLoopback(url: URL): boolean {
  return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
}

export async function publishSnapshot(snapshot: Snapshot, { targets, env = process.env, request = fetch }: { targets?: SnapshotTarget[]; env?: NodeJS.ProcessEnv; request?: typeof fetch } = {}) {
  if (!targets) {
    if (!env.LOL_CARD_TARGETS_FILE) return [];
    try { targets = JSON.parse(await readFile(env.LOL_CARD_TARGETS_FILE, 'utf8')) as SnapshotTarget[]; }
    catch { throw new CardError('TARGETS_INVALID', '国内/国外同步配置无法读取，本地数据已保留。'); }
  }
  if (!Array.isArray(targets) || targets.length > 8) throw new CardError('TARGETS_INVALID', '同步目标配置格式无效。');
  const body = JSON.stringify(validateSnapshot(snapshot));
  // 各站并发、各自超时；一端失败不取消另一端，返回结果不包含 URL 或认证头。
  return Promise.all(targets.map(async (target, index): Promise<{ name: string; ok: boolean; code: string }> => {
    const name = typeof target.name === 'string' ? target.name.slice(0, 20) : `站点 ${index + 1}`;
    let url;
    try { url = new URL(target.url); } catch { return { name, ok: false, code: 'INVALID_URL' }; }
    const validScheme = url.protocol === 'https:' || isLoopback(url);
    if (!validScheme || url.username || url.password || url.search || url.hash || !['/api/snapshot', '/lol-card/api/snapshot'].includes(url.pathname)) {
      return { name, ok: false, code: 'INVALID_URL' };
    }
    const method = target.method === 'PUT' ? 'PUT' : 'POST';
    const token = /^[A-Z][A-Z0-9_]+$/.test(target.tokenEnv || '') ? env[target.tokenEnv] : null;
    if (!token || token.length < 32) return { name, ok: false, code: 'TOKEN_MISSING' };
    try {
      const response = await request(url, {
        method,
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body,
        signal: AbortSignal.timeout(12000),
      });
      if (response.ok) return { name, ok: true, code: 'SYNCED' };
      let serverCode = null;
      if (typeof response.json === 'function') {
        try {
          const payload = await response.json();
          if (SAFE_ERROR_CODES.has(payload?.code)) serverCode = payload.code;
        } catch { /* 忽略非 JSON 响应体 */ }
      }
      return { name, ok: false, code: serverCode || `HTTP_${response.status}` };
    } catch (error) {
      return { name, ok: false, code: error?.name === 'TimeoutError' ? 'TIMEOUT' : 'UPLOAD_FAILED' };
    }
  }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  (async () => {
    const snapshot = await readSnapshot();
    if (!snapshot) {
      console.error(JSON.stringify({ ok: false, code: 'NO_LOCAL_SNAPSHOT', message: '本地尚无已采集快照，请先运行 pnpm sync:client。' }));
      process.exitCode = 1;
      return;
    }
    const results = await publishSnapshot(snapshot);
    const allOk = results.length > 0 && results.every(r => r.ok);
    console.log(JSON.stringify({ ok: allOk, syncedAt: snapshot.syncedAt, targets: results }));
    if (results.length > 0 && !allOk) process.exitCode = 1;
  })();
}




