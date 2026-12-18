/**
 * SekaliPay Reseller API client.
 * Base URL: https://sekalipay.com/api/v1
 * Every request requires the X-APIKEY header.
 *
 * Endpoints used:
 *  GET  /v1/balance                -> check reseller balance
 *  GET  /v1/balance/channels       -> top-up payment channels (on/off status)
 *  POST /v1/balance                -> create a top-up invoice
 *  GET  /v1/balance/mutations      -> balance history (used to confirm payment)
 *  GET  /v1/item/{id}?quantity=N   -> check item availability & price before ordering
 *  POST /v1/trx/inquiry            -> postpaid bill inquiry (returns inquiry_token)
 *  POST /v1/trx                    -> create a purchase transaction (reseller balance debited)
 *  GET  /v1/trx/{ref_id}           -> fetch a transaction by ref_id (idempotency handling)
 */

const BASE_URL = process.env.SEKALIPAY_BASE_URL || 'https://sekalipay.com/api/v1';

async function request(method, path, body) {
  const headers = {
    'X-APIKEY': process.env.SEKALIPAY_API_KEY,
    Accept: 'application/json',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(BASE_URL + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  let json = null;
  try {
    json = await res.json();
  } catch (_) {
    /* non-JSON responses are ignored; HTTP errors still throw via status below */
  }

  if (!res.ok) {
    const err = new Error((json && json.message) || `HTTP ${res.status}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

module.exports = {
  /** GET /v1/balance -> { message, data: { balance } } */
  getBalance: () => request('GET', '/balance'),

  /** GET /v1/balance/channels -> data[]: service, name, type, minimum, maximum, fee_flat, fee_percentage, status */
  getChannels: () => request('GET', '/balance/channels'),

  /**
   * POST /v1/balance (Top Up)
   * payload: { ref_id, code, amount }
   * amount = TOTAL invoice paid by the buyer; price = amount credited to balance.
   */
  createTopup: (payload) => request('POST', '/balance', payload),

  /** GET /v1/balance/mutations?page=&per_page=&direction=&type= */
  getMutations: (query = {}) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') params.set(k, v);
    }
    const qs = params.toString();
    return request('GET', `/balance/mutations${qs ? '?' + qs : ''}`);
  },

  /** GET /v1/item/{id}?quantity=N — availability, price, and required fields for the item. */
  getItem: (itemId, quantity) =>
    request('GET', `/item/${encodeURIComponent(itemId)}${quantity ? `?quantity=${encodeURIComponent(quantity)}` : ''}`),

  /** POST /v1/trx/inquiry — step 1 of the postpaid bill flow. */
  inquiry: (payload) => request('POST', '/trx/inquiry', payload),

  /**
   * POST /v1/trx — step 2 (and regular product purchase).
   * payload: { ref_id, carts: [{ item_id, quantity, note, inquiry_token?, zone_id? }] }
   */
  createTrx: (payload) => request('POST', '/trx', payload),

  /** GET /v1/trx/{ref_id} — order status (used on REF_ID_ALREADY_EXIST / re-check). */
  getTrx: (refId) => request('GET', `/trx/${encodeURIComponent(refId)}`),
};
