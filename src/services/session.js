const sessions = new Map();

const MAX_AGE = 60 * 60 * 1000; // 1 jam tanpa aktivitas -> sesi dibersihkan

function keyOf(ctx) {
  const chatId = ctx.chat?.id ?? ctx.from?.id;
  const userId = ctx.from?.id ?? 'anon';
  return `${chatId}:${userId}`;
}

export function getSession(ctx) {
  const key = keyOf(ctx);
  let session = sessions.get(key);
  if (!session) {
    session = {
      lastList: null,
      filters: {},
      flow: null,
      search: null,
      cek: null,
      topup: null,
      updatedAt: Date.now(),
    };
    sessions.set(key, session);
  }
  session.updatedAt = Date.now();
  return session;
}

export function resetSession(ctx) {
  sessions.delete(keyOf(ctx));
  return getSession(ctx);
}

export function clearFlow(session) {
  session.flow = null;
  session.cek = null;
  session.topup = null;
}

setInterval(() => {
  const now = Date.now();
  for (const [key, session] of sessions) {
    if (now - session.updatedAt > MAX_AGE) sessions.delete(key);
  }
}, 15 * 60_000).unref?.();
