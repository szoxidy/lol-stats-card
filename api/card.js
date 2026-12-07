let handlerPromise;

async function getHandler() {
  if (!handlerPromise) {
    handlerPromise = import('../src/server.mjs')
      .then(({ createCardHandler }) => createCardHandler({
        localSync: false,
        region: process.env.LOL_CARD_REGION || '海外'
      }).handler)
      .catch(error => {
        handlerPromise = null;
        throw error;
      });
  }
  return handlerPromise;
}

export default async function vercelHandler(req, res) {
  try {
    const handler = await getHandler();
    await handler(req, res);
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'REQUEST_FAILED';
    console.error('[lol-stats-card] serverless error:', code, error?.name || 'Error');
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ code, message: '服务暂不可用。' }));
    } else {
      res.end();
    }
  }
}
