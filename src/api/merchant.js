import crypto from 'node:crypto';
import { config } from '../config.js';
import { ApiError } from './client.js';

function sign(bodyString) {
  return crypto.createHmac('sha256', config.merchantSecretKey).update(bodyString).digest('hex');
}

async function request(method, path, body) {
  if (!config.merchantApiKey || !config.merchantSecretKey) {
    throw new ApiError(0, 'MERCHANT_NOT_CONFIGURED', 'Payment gateway merchant belum diatur.');
  }

  const url = config.merchantBaseUrl + path;
  const bodyString = body === undefined ? '' : JSON.stringify(body);

  const headers = { 'X-API-Key': config.merchantApiKey, Accept: 'application/json' };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    headers['X-Signature'] = sign(bodyString);
  }

  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : bodyString,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new ApiError(0, 'NETWORK_ERROR', 'Tidak dapat menghubungi server payment gateway.', { cause: err.message });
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

  if (!res.ok || json?.status === false) {
    const code = json?.message || json?.error || `HTTP_${res.status}`;
    const message = json?.error || json?.message || `Permintaan payment gateway gagal (HTTP ${res.status})`;
    throw new ApiError(res.status, String(code), message, json);
  }

  return json;
}

export const merchant = {
  paymentMethods: () => request('GET', '/payment-methods'),
  createPayment: (body) => request('POST', '/payment', body),
  // GET /api/v1/gateway/payment/{merchant_ref_id}
  // Respons: { status: true, message: "OK", data: { status: "pending|paid|completed|canceled|failed", ... } }
  paymentStatus: (ref) => request('GET', `/payment/${encodeURIComponent(ref)}`),
};

/**
 * Status dari respons GET /payment/{merchant_ref_id}.
 * Field-nya ada di data.status dan berupa string.
 */
export function merchantPaymentStatus(res) {
  const data = res?.data || res || {};
  // Beberapa respons lama bisa menaruh status di dalam data.data.
  const status = [data.status, data?.data?.status].find((value) => typeof value === 'string');
  return status ? status.toLowerCase() : '';
}