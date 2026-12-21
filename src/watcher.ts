// @ts-nocheck
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverClient, createLcuClient } from './lcu.ts';
import { collectSnapshot, readSnapshot, saveSnapshot } from './collector.ts';
import { mergeSnapshots, CardError } from './model.ts';
import { publishSnapshot } from './publish.ts';
import type { LcuClient, LcuConnection, Snapshot } from './types.ts';

const ACTIVE_PHASES = new Set(['InProgress', 'WaitingForStats', 'PreEndOfGame', 'Reconnect']);
const SETTLED_PHASES = new Set(['EndOfGame', 'Lobby', 'None']);

export function shouldSyncTransition(previousPhase: string | null, nextPhase: string | null): boolean {
  if (!nextPhase) return false;
  if (previousPhase === null) return !ACTIVE_PHASES.has(nextPhase);
  return ACTIVE_PHASES.has(previousPhase) && SETTLED_PHASES.has(nextPhase);
}

export async function syncOnce({ collect = collectSnapshot, publish = publishSnapshot, file }: { collect?: () => Promise<Snapshot>; publish?: typeof publishSnapshot; file?: string } = {}) {
  const incoming = await collect();
  const merged = mergeSnapshots(await readSnapshot(file), incoming);
  await saveSnapshot(merged, file);
  const targets = await publish(merged);
  return { syncedAt: merged.syncedAt, games: merged.history.games.length, targets };
}

export async function runWatcher({
  discover = discoverClient,
  makeClient = createLcuClient,
  sync = syncOnce,
  idleMs = Number(process.env.LOL_CARD_IDLE_MS || 15000),
  activeMs = Number(process.env.LOL_CARD_ACTIVE_MS || 5000),
  settleDelayMs = Number(process.env.LOL_CARD_SETTLE_MS || 4000),
  signal
}: { discover?: () => Promise<LcuConnection>; makeClient?: (connection: LcuConnection) => LcuClient; sync?: typeof syncOnce; idleMs?: number; activeMs?: number; settleDelayMs?: number; signal?: AbortSignal } = {}): Promise<void> {
  let lastPhase = null;
  let syncedOnSession = false;
  const sleep = (ms: number) => new Promise<void>(resolve => {
    if (signal?.aborted) { resolve(); return; }
    const onAbort = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

  while (!signal?.aborted) {
    let phase = null;
    try {
      const connection = await discover();
      const get = makeClient(connection);
      phase = await get('/lol-gameflow/v1/gameflow-phase');
    } catch {
      lastPhase = null;
      syncedOnSession = false;
      await sleep(idleMs);
      continue;
    }

    const trigger = (!syncedOnSession && shouldSyncTransition(null, phase)) || shouldSyncTransition(lastPhase, phase);
    lastPhase = typeof phase === 'string' ? phase : lastPhase;

    if (trigger) {
      if (syncedOnSession && settleDelayMs > 0) await sleep(settleDelayMs);
      if (signal?.aborted) break;
      try {
        const result = await sync();
        syncedOnSession = true;
        console.log(JSON.stringify({ ok: true, event: 'auto_sync', phase: lastPhase, games: result.games, syncedAt: result.syncedAt, targets: result.targets }));
      } catch (error) {
        const code = error instanceof CardError ? error.code : 'SYNC_FAILED';
        console.error(JSON.stringify({ ok: false, event: 'auto_sync', code }));
      }
    }
    await sleep(activeMs);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const controller = new AbortController();
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => controller.abort());
  console.log(JSON.stringify({ ok: true, event: 'watcher_started' }));
  await runWatcher({ signal: controller.signal });
}




