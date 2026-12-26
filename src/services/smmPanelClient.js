// Klien API Pusat Panel SMM. Tanpa retry otomatis untuk order (mencegah order ganda).
import { config } from '../config.js';

const DEFAULT_API_URL = 'https://pusatpanelsmm.com/api/json.php';
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BULK_IDS = 100;

export class SmmPanelError extends Error {
  constructor(message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = 'SmmPanelError';
    this.status = options.status;
    this.data = options.data;
    this.raw = options.raw;
    this.code = options.code;
  }
}

function redactSecrets(text, secrets) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join('••••');
  }
  return out;
}

/** Bersihkan daftar ID massal: pisahkan koma, buang spasi/kosong, maksimal 100 ID unik. */
export function normalizeIds(ids) {
  const source = Array.isArray(ids) ? ids : String(ids ?? '').split(',');
  const cleaned = [...new Set(source.map((id) => String(id).trim()).filter(Boolean))];

  if (cleaned.length === 0) {
    throw new SmmPanelError('ID tidak boleh kosong.', { code: 'EMPTY_IDS' });
  }
  if (cleaned.length > MAX_BULK_IDS) {
    throw new SmmPanelError(`Maksimal ${MAX_BULK_IDS} ID per permintaan.`, { code: 'TOO_MANY_IDS' });
  }
  return cleaned.join(',');
}

function requiredId(value, message) {
  const text = String(value ?? '').trim();
  if (!text) throw new SmmPanelError(message, { code: 'MISSING_ID' });
  return text;
}

function nonEmptyOverrides(map) {
  return Object.fromEntries(
    Object.entries(map ?? {}).filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== ''),
  );
}

export function createSmmPanelClient(options = {}) {
  const apiKey = String(options.apiKey ?? process.env.SMM_PANEL_API_KEY ?? '').trim();
  const secretKey = String(options.secretKey ?? process.env.SMM_PANEL_SECRET_KEY ?? '').trim();

  if (!apiKey || !secretKey) {
    throw new SmmPanelError('SMM_PANEL_API_KEY dan SMM_PANEL_SECRET_KEY wajib diisi.', {
      code: 'MISSING_CREDENTIALS',
    });
  }

  const rawTimeout = Number(options.timeout ?? DEFAULT_TIMEOUT_MS);
  const config = {
    apiUrl:
      String(options.apiUrl ?? process.env.SMM_PANEL_API_URL ?? DEFAULT_API_URL).trim() || DEFAULT_API_URL,
    timeout: Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_TIMEOUT_MS,
    fetchImpl: options.fetchImpl ?? ((...args) => fetch(...args)),
    actions: {
      profile: 'profile',
      services: 'services',
      order: 'order',
      status: 'status',
      refill: 'refill',
      refillMass: 'refill',
      cancel: 'cancel',
      cancelMass: 'cancel',
      refillStatus: 'refill_status',
      refillStatusMass: 'refill_status',
      ...nonEmptyOverrides(options.actions),
    },
    fields: {
      statusId: 'id',
      orderId: 'order',
      orderIds: 'orders',
      refillId: 'refill',
      refillIds: 'refills',
      ...nonEmptyOverrides(options.fields),
    },
  };

  async function request(action, params = {}) {
    const body = new URLSearchParams();
    body.set('api_key', apiKey);
    body.set('secret_key', secretKey);
    body.set('action', String(action));
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === '') continue;
      body.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeout);
    let response;
    let rawText = '';

    try {
      response = await config.fetchImpl(config.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: controller.signal,
      });
      rawText = await response.text();
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw new SmmPanelError('Permintaan ke Jasa sosmed melewati batas waktu.', {
          code: 'TIMEOUT',
          cause: error,
        });
      }
      throw new SmmPanelError('Gagal terhubung ke Jasa sosmed. Coba lagi nanti.', {
        code: 'NETWORK_ERROR',
        cause: error,
      });
    } finally {
      clearTimeout(timer);
    }

    let json;
    try {
      json = JSON.parse(rawText);
    } catch {
      throw new SmmPanelError(`Respons Jasa sosmed bukan JSON (HTTP ${response?.status ?? '-'}).`, {
        status: response?.status,
        raw: rawText,
        code: 'INVALID_JSON',
      });
    }

    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      throw new SmmPanelError('Respons Jasa sosmed tidak valid.', {
        status: response?.status,
        raw: rawText,
        code: 'INVALID_RESPONSE',
      });
    }

    if (json.status === false) {
      const message = redactSecrets(
        String(json.data?.msg || json.msg || 'Jasa sosmed menolak permintaan.').trim() ||
          'Jasa sosmed menolak permintaan.',
        [apiKey, secretKey],
      );
      throw new SmmPanelError(message, {
        status: false,
        data: json.data,
        raw: json,
        code: 'API_ERROR',
      });
    }

    if (response && response.ok === false && json.status !== true) {
      throw new SmmPanelError(`Jasa sosmed mengembalikan HTTP ${response.status}.`, {
        status: response.status,
        data: json.data,
        raw: json,
        code: 'HTTP_ERROR',
      });
    }

    return json.data === undefined ? json : json.data;
  }

  function call(actionKey, params = {}) {
    const action = config.actions[actionKey] || actionKey;
    return request(action, params);
  }

  function order(input = {}) {
    const service = input.service ?? input.service_id;
    const data = input.data ?? input.target ?? input.link;

    if (service === undefined || service === null || String(service).trim() === '') {
      throw new SmmPanelError('Service ID wajib diisi.', { code: 'MISSING_SERVICE' });
    }
    if (data === undefined || data === null || (typeof data === 'string' && data.trim() === '')) {
      throw new SmmPanelError('Target URL/username wajib diisi.', { code: 'MISSING_DATA' });
    }

    const params = {
      service: String(service).trim(),
      data: typeof data === 'object' ? JSON.stringify(data) : String(data).trim(),
    };

    const knownFields = ['quantity', 'komen', 'username', 'runs', 'interval', 'expiry'];
    for (const key of knownFields) {
      const value = input[key];
      if (value === undefined || value === null || value === '') continue;
      if (key === 'quantity') {
        const quantity = Number(value);
        if (!Number.isFinite(quantity) || quantity <= 0) {
          throw new SmmPanelError('Quantity harus berupa angka positif.', { code: 'INVALID_QUANTITY' });
        }
        params.quantity = String(quantity);
      } else {
        // Komentar custom boleh berisi baris baru; nilainya tidak diubah.
        params[key] = typeof value === 'object' ? JSON.stringify(value) : String(value);
      }
    }

    const reserved = new Set(['service', 'service_id', 'data', 'target', 'link', ...knownFields]);
    for (const [key, value] of Object.entries(input)) {
      if (reserved.has(key)) continue;
      if (value === undefined || value === null || value === '') continue;
      params[key] = typeof value === 'object' ? JSON.stringify(value) : String(value);
    }

    return call('order', params);
  }

  return {
    profile() {
      return call('profile');
    },

    services() {
      return call('services');
    },

    order,

    status(orderId) {
      return call('status', {
        [config.fields.statusId]: requiredId(orderId, 'ID order wajib diisi.'),
      });
    },

    refill(orderId) {
      return call('refill', {
        [config.fields.orderId]: requiredId(orderId, 'ID order wajib diisi.'),
      });
    },

    refillMass(orderIds) {
      return call('refillMass', {
        [config.fields.orderIds]: normalizeIds(orderIds),
      });
    },

    cancel(orderId) {
      return call('cancel', {
        [config.fields.orderId]: requiredId(orderId, 'ID order wajib diisi.'),
      });
    },

    cancelMass(orderIds) {
      return call('cancelMass', {
        [config.fields.orderIds]: normalizeIds(orderIds),
      });
    },

    refillStatus(refillId) {
      return call('refillStatus', {
        [config.fields.refillId]: requiredId(refillId, 'ID refill wajib diisi.'),
      });
    },

    refillStatusMass(refillIds) {
      return call('refillStatusMass', {
        [config.fields.refillIds]: normalizeIds(refillIds),
      });
    },

    raw(action, params = {}) {
      return request(action, params);
    },
  };
}

/** Klien panel SMM dengan pengaturan dari config/.env (dipakai handler dan pembayaran otomatis). */
export function buildConfiguredSmmPanelClient() {
  return createSmmPanelClient({
    apiUrl: config.smmPanelApiUrl,
    apiKey: config.smmPanelApiKey,
    secretKey: config.smmPanelSecretKey,
    timeout: config.smmPanelTimeoutMs,
    actions: {
      refill: config.smmPanelActionRefill,
      refillMass: config.smmPanelActionRefillMass,
      cancel: config.smmPanelActionCancel,
      cancelMass: config.smmPanelActionCancelMass,
      refillStatus: config.smmPanelActionRefillStatus,
      refillStatusMass: config.smmPanelActionRefillStatusMass,
    },
    fields: {
      statusId: config.smmPanelFieldStatusId,
      orderId: config.smmPanelFieldOrderId,
      orderIds: config.smmPanelFieldOrderIds,
      refillId: config.smmPanelFieldRefillId,
      refillIds: config.smmPanelFieldRefillIds,
    },
  });
}
