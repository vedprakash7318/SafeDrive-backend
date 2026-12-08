import crypto from 'crypto';

const DEFAULT_OMIXO_BASE_URL = 'https://api.omixo.ai/api/v1';
const REQUEST_TIMEOUT_MS = 15000;

const getOmixoConfig = () => ({
  apiKey: (process.env.OMIXO_API_KEY || '').trim(),
  baseUrl: (process.env.OMIXO_BASE_URL || DEFAULT_OMIXO_BASE_URL).replace(/\/+$/, ''),
  callerId: (process.env.OMIXO_CALLER_ID || '').trim(),
  pinConnectDid: (process.env.OMIXO_PIN_CONNECT_DID || process.env.OMIXO_CALLER_ID || '').trim(),
  callMode: (process.env.OMIXO_CALL_MODE || 'click_to_call').trim().toLowerCase(),
  webhookSecret: (process.env.OMIXO_WEBHOOK_SECRET || '').trim(),
  webhookUrl: (process.env.OMIXO_WEBHOOK_URL || '').trim()
});

/**
 * Normalize phone numbers to clean Omixo format:
 * - Bare 10-digit Indian numbers -> 91 + 10 digits
 * - Already country-prefixed numbers (11-15 digits) -> digits only
 */
export const formatOmixoPhone = (phone) => {
  const digits = (phone || '').toString().replace(/\D/g, '');
  if (!digits || digits.length < 10) return '';
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`;
  return digits;
};

/**
 * Extract last 10 digits for matching Indian mobile numbers in ScanLog records
 */
export const extractLast10Digits = (phone) => {
  const digits = (phone || '').toString().replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
};

const omixoRequest = async (path, { method = 'GET', body } = {}) => {
  const { apiKey, baseUrl } = getOmixoConfig();

  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      status: 0,
      error: 'missing_api_key',
      message: 'OMIXO_API_KEY is not configured.'
    };
  }

  const headers = {
    'X-API-Key': apiKey,
    'Accept': 'application/json'
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });

    const rawText = await response.text();
    let data = {};
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch {
      data = { message: rawText };
    }

    if (!response.ok || data?.ok === false) {
      return {
        ok: false,
        configured: true,
        status: response.status,
        error: data?.error || `http_${response.status}`,
        message: data?.message || `Omixo API error (${response.status})`,
        raw: data
      };
    }

    return {
      ok: true,
      configured: true,
      status: response.status,
      data
    };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      status: 0,
      error: err.name === 'TimeoutError' ? 'timeout' : 'network_error',
      message: err.message || 'Failed to connect to Omixo API'
    };
  }
};

/**
 * Omixo Click-to-Call Masked Bridge
 * Rings the scanner/citizen first (`agent`), then bridges to the owner (`destination`),
 * presenting Omixo's DID (`caller_id`) to both sides so personal numbers remain hidden.
 */
export const initiateOmixoMaskedCall = async ({
  citizenPhone,
  ownerPhone,
  callerId = ''
}) => {
  const config = getOmixoConfig();
  const formattedCitizen = formatOmixoPhone(citizenPhone);
  const formattedOwner = formatOmixoPhone(ownerPhone);

  if (!formattedCitizen) {
    return {
      success: false,
      configured: Boolean(config.apiKey),
      message: 'Invalid citizen caller phone number.'
    };
  }

  if (!formattedOwner) {
    return {
      success: false,
      configured: Boolean(config.apiKey),
      message: 'Invalid owner target phone number.'
    };
  }

  const rawCallerId = (callerId || config.callerId || '').trim();
  const resolvedCallerId = rawCallerId
    ? (formatOmixoPhone(rawCallerId) || rawCallerId.replace(/\D/g, '') || rawCallerId)
    : '';
  const payload = {
    agent: formattedCitizen,
    destination: formattedOwner
  };
  if (resolvedCallerId) {
    payload.caller_id = resolvedCallerId;
  }

  const res = await omixoRequest('/calls/click-to-call', {
    method: 'POST',
    body: payload
  });

  if (!res.ok) {
    console.error('Omixo Click-to-Call Error:', res.status, res.error, res.message);
    return {
      success: false,
      configured: res.configured,
      mode: 'CLICK_TO_CALL',
      provider: 'OMIXO',
      errorCode: res.error,
      error: res.message,
      message: `Omixo Call Service: ${res.message}`
    };
  }

  const data = res.data || {};
  const callId = data.call_id || data.channel || null;
  const presentedDid = data.caller_id || resolvedCallerId || null;

  return {
    success: true,
    configured: true,
    mode: 'CLICK_TO_CALL',
    provider: 'OMIXO',
    callId: callId ? String(callId) : null,
    channel: data.channel ? String(data.channel) : null,
    callerId: presentedDid ? String(presentedDid) : null,
    raw: data,
    message: 'Masked call initiated successfully. You will receive an incoming call on your phone shortly to connect!'
  };
};

/**
 * Omixo PIN Connect — Masked Session
 * Generates a temporary 4-digit PIN locked to caller & owner with max call cap & webhook callbacks.
 */
export const createOmixoMaskedSession = async ({
  citizenPhone,
  ownerPhone,
  purpose = '',
  timeLimit = 300,
  ttlMinutes = 15,
  maxUses = 1,
  twoWay = false,
  webhookUrl = ''
}) => {
  const config = getOmixoConfig();
  const formattedCitizen = formatOmixoPhone(citizenPhone);
  const formattedOwner = formatOmixoPhone(ownerPhone);

  if (!formattedOwner) {
    return {
      success: false,
      configured: Boolean(config.apiKey),
      message: 'Invalid owner target phone number.'
    };
  }

  const resolvedWebhook = (webhookUrl || config.webhookUrl || '').trim();
  const payload = {
    owner_number: formattedOwner,
    ttl_minutes: ttlMinutes,
    max_uses: maxUses,
    two_way: twoWay,
    max_call_seconds: timeLimit
  };

  if (formattedCitizen) {
    payload.caller_bind = formattedCitizen;
  }
  if (purpose) {
    payload.purpose = String(purpose).slice(0, 200);
  }
  if (resolvedWebhook) {
    payload.webhook_url = resolvedWebhook;
  }

  const res = await omixoRequest('/masked-sessions', {
    method: 'POST',
    body: payload
  });

  if (!res.ok) {
    console.error('Omixo PIN Connect Error:', res.status, res.error, res.message);
    return {
      success: false,
      configured: res.configured,
      mode: 'PIN_CONNECT',
      provider: 'OMIXO',
      errorCode: res.error,
      error: res.message,
      message: `Omixo PIN Connect: ${res.message}`
    };
  }

  const session = res.data?.session || {};
  return {
    success: true,
    configured: true,
    mode: 'PIN_CONNECT',
    provider: 'OMIXO',
    sessionId: session.id != null ? String(session.id) : null,
    pin: session.pin ? String(session.pin) : null,
    expiresAt: session.expires_at || null,
    callerId: config.pinConnectDid || null,
    raw: session,
    message: 'Masked PIN session created successfully.'
  };
};

/**
 * Cut a live Omixo call by call_id
 */
export const hangupOmixoCall = async ({ callId }) => {
  if (!callId) {
    return { success: false, message: 'callId is required' };
  }
  const res = await omixoRequest('/calls/hangup', {
    method: 'POST',
    body: { call_id: String(callId) }
  });
  return res.ok
    ? { success: true, data: res.data }
    : { success: false, error: res.error, message: res.message };
};

/**
 * Fetch recent Omixo CDR records
 */
export const getOmixoCallRecords = async ({ limit = 50 } = {}) => {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const res = await omixoRequest(`/calls/records?limit=${safeLimit}`);
  return res.ok
    ? { success: true, records: res.data?.records || [] }
    : { success: false, error: res.error, message: res.message };
};

/**
 * Verify Omixo webhook HMAC-SHA256 signature (`X-Omixo-Signature: sha256=<hex>`)
 */
export const verifyOmixoWebhookSignature = ({ rawBody, signatureHeader, secret }) => {
  const signingSecret = (secret || getOmixoConfig().webhookSecret || '').trim();
  if (!signingSecret) return true;
  if (!signatureHeader || !rawBody) return false;

  const expected = `sha256=${crypto
    .createHmac('sha256', signingSecret)
    .update(rawBody)
    .digest('hex')}`;

  const sigBuf = Buffer.from(String(signatureHeader).trim());
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;

  return crypto.timingSafeEqual(sigBuf, expBuf);
};
