import { createCardHandler } from '../src/server.mjs';

const { handler } = createCardHandler({
  localSync: false,
  region: process.env.LOL_CARD_REGION || '海外'
});

export default handler;
