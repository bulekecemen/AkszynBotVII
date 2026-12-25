const sessions = new Map();
const MAX_AGE = 60 * 60 * 1000;

function fresh() {
  return {
    flow: null,
    awaiting: null,
    filters: {},
    history: [],
    currentList: null,
    lastList: null,
    search: null,
    topupId: null,
    awaitingProofTopupId: null,
    awaitingVoucherOrderId: null,
    verify: { captcha: null, captchaOk: false, done: false },
    ai: { history: [], lastAt: 0 },
    admin: null,
    smm: null,
    updatedAt: Date.now(),
  };
}

function keyOf(source) {
  return String(source?.from?.id ?? source?.chat?.id ?? 'anon');
}

export function getSession(source) {
  const key = keyOf(source);
  let session = sessions.get(key);
  if (!session) {
    session = fresh();
    sessions.set(key, session);
  }
  session.updatedAt = Date.now();
  return session;
}

export function resetSession(source) {
  const key = keyOf(source);
  const session = fresh();
  sessions.set(key, session);
  return session;
}

export function sessionMiddleware() {
  return (ctx, next) => {
    if (ctx.from) ctx.session = getSession(ctx);
    return next();
  };
}

setInterval(() => {
  const now = Date.now();
  for (const [key, session] of sessions) {
    if (now - session.updatedAt > MAX_AGE) sessions.delete(key);
  }
}, 15 * 60_000).unref?.();
