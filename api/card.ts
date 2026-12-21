// @ts-nocheck
import { Readable } from 'node:stream';
import { createCardHandler } from '../src/server.ts';
import type { CardRequest, CardResponse } from '../src/types.ts';

const { handler } = createCardHandler({
  localSync: false,
  region: process.env.LOL_CARD_REGION || '海外'
});

function invokeNodeHandler(request: Request): Promise<Response> {
  return new Promise((resolve, reject) => {
    const url = new URL(request.url);
    const headers = Object.fromEntries(request.headers.entries());
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';

    (hasBody ? request.arrayBuffer() : Promise.resolve(null)).then((buffer: ArrayBuffer | null) => {
      const chunks = buffer ? [Buffer.from(buffer)] : [];
      const req = Readable.from(chunks);
      const typedReq = req as typeof req & CardRequest;
      typedReq.method = request.method;
      typedReq.url = `${url.pathname}${url.search}`;
      typedReq.headers = headers;
      typedReq.socket = { remoteAddress: '127.0.0.1' };

      let statusCode = 200;
      const responseHeaders = new Headers();
      const outChunks: Buffer[] = [];

      const res = {
        headersSent: false,
        writeHead(status: number, hdrs: Record<string, unknown> = {}) {
          statusCode = status;
          for (const [key, value] of Object.entries(hdrs)) {
            if (value !== undefined) responseHeaders.set(key, String(value));
          }
          this.headersSent = true;
          return this;
        },
        setHeader(key: string, value: unknown) {
          responseHeaders.set(key, String(value));
        },
        write(chunk: string | Buffer | Uint8Array) {
          if (chunk) outChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          return true;
        },
        end(chunk?: string | Buffer | Uint8Array) {
          if (chunk) outChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          this.headersSent = true;
          const body = statusCode === 304 || statusCode === 204 ? null : Buffer.concat(outChunks);
          resolve(new Response(body, { status: statusCode, headers: responseHeaders }));
        }
      };

      Promise.resolve(handler(typedReq as never, res as never)).catch(reject);
    }, reject);
  });
}

export default {
  async fetch(request) {
    try {
      return await invokeNodeHandler(request);
    } catch (error) {
      const code = typeof error?.code === 'string' ? error.code : 'REQUEST_FAILED';
      console.error('[lol-stats-card] serverless error:', code, error?.name || 'Error');
      return new Response(JSON.stringify({ code, message: '服务暂不可用。' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
      });
    }
  }
};




