import { createCardHandler } from '../src/server.mjs';

const { handler } = createCardHandler({
  localSync: false,
  region: process.env.LOL_CARD_REGION || '海外'
});

export default async function vercelHandler(req, res) {
  try {
    await handler(req, res);
  } catch (error) {
    console.error('[lol-stats-card] unhandled serverless error:', error?.code || error?.name || 'Error', error?.message || '');
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ code: 'REQUEST_FAILED', message: '服务暂不可用。' }));
    } else {
      res.end();
    }
  }
}
