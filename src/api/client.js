import { config } from '../config.js';

export class ApiError extends Error {
  constructor(status, code, message, payload = null) {
    super(message || code || 'Request gagal');
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

async function request(method, path, { query, body } = {}) {
  if (!config.apiKey) {
    throw new ApiError(0, 'MISSING_API_KEY', 'SEKALIPAY_API_KEY belum diatur.');
  }

  const url = new URL(config.baseUrl + path);
  for (const [key, value] of Object.entries(query || {})) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, String(value));
    }
  }

  const headers = { 'X-APIKEY': config.apiKey, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new ApiError(0, 'NETWORK_ERROR', 'Tidak dapat menghubungi server SekaliPay.', { cause: err.message });
  }

  const text = await res.text();
  let json = {};
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { message: text.slice(0, 300) };
    }
  }

  if (!res.ok) {
    const code = json?.message || json?.error || `HTTP_${res.status}`;
    const message = json?.error || json?.message || `Permintaan gagal (HTTP ${res.status})`;
    throw new ApiError(res.status, String(code), message, json);
  }

  return json;
}

export const api = {
  balance: () => request('GET', '/v1/balance'),
  channels: () => request('GET', '/v1/balance/channels'),
  mutations: (query) => request('GET', '/v1/balance/mutations', { query }),
  topup: (body) => request('POST', '/v1/balance', { body }),

  items: (query) => request('GET', '/v1/item', { query }),
  item: (id, query) => request('GET', `/v1/item/${encodeURIComponent(id)}`, { query }),
  validate: (body) => request('POST', '/v1/item/validate', { body }),
  validationServices: (query) => request('GET', '/v1/validation/services', { query }),

  lock: (body) => request('POST', '/v1/item/lock', { body }),
  locks: () => request('GET', '/v1/item/lock'),
  unlock: (token) => request('DELETE', `/v1/item/lock/${encodeURIComponent(token)}`),

  trxList: (query) => request('GET', '/v1/trx', { query }),
  trxCreate: (body) => request('POST', '/v1/trx', { body }),
  inquiry: (body) => request('POST', '/v1/trx/inquiry', { body }),
  trxDetail: (ref) => request('GET', `/v1/trx/${encodeURIComponent(ref)}`),

  leaderboard: () => request('GET', '/v1/leaderboard'),
  leaderboardProfile: () => request('GET', '/v1/leaderboard/profile'),

  sandbox: (body) => request('POST', '/v1/order/sandbox', { body }),

  webhookInfo: () => request('GET', '/v1/webhook'),
  webhookSet: (body) => request('PUT', '/v1/webhook', { body }),
  webhookSecret: () => request('POST', '/v1/webhook/secret'),
  webhookTest: () => request('POST', '/v1/webhook/test'),
};
