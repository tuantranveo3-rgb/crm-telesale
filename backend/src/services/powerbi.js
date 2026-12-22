// Client Power BI (Service Principal) — CHỈ chạy phía server, secret không bao giờ gửi xuống trình duyệt.
// Cùng khuôn với factory-po-app (src/lib/powerbi/server.ts): xin token OAuth2 client-credentials,
// gọi executeQueries với câu DAX. Power BI giới hạn 40 request/phút nên CRM đồng bộ theo lịch
// vào bảng riêng, không gọi trực tiếp mỗi lần mở trang.

const { withRetry } = require('./netRetry');

// Chỉ đọc nên luôn thử lại được; đọc luôn nội dung trả về trong lượt thử để đứt giữa chừng cũng thử lại
const request = (url, init) => withRetry(async () => {
  const res = await fetch(url, init);
  const text = await res.text();
  if ([502, 503, 504].includes(res.status)) throw new Error(`HTTP status ${res.status}`);
  return { ok: res.ok, status: res.status, text };
}, { where: 'Power BI' });
const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };

const TOKEN_SCOPE = 'https://analysis.windows.net/powerbi/api/.default';

class PowerBIError extends Error {
  constructor(message, status, hint) {
    super(message);
    this.name = 'PowerBIError';
    this.status = status;
    this.hint = hint;
  }
}

function getConfig() {
  const cfg = {
    tenantId: process.env.POWERBI_TENANT_ID || '',
    clientId: process.env.POWERBI_CLIENT_ID || '',
    clientSecret: process.env.POWERBI_CLIENT_SECRET || '',
    workspaceId: process.env.POWERBI_WORKSPACE_ID || '',
    datasetId: process.env.POWERBI_SALES_DATASET_ID || '',
  };
  const names = {
    tenantId: 'POWERBI_TENANT_ID', clientId: 'POWERBI_CLIENT_ID', clientSecret: 'POWERBI_CLIENT_SECRET',
    workspaceId: 'POWERBI_WORKSPACE_ID', datasetId: 'POWERBI_SALES_DATASET_ID',
  };
  const missing = Object.keys(cfg).filter(k => !cfg[k]).map(k => names[k]);
  return { cfg, missing };
}

function isConfigured() {
  return getConfig().missing.length === 0;
}

let tokenCache = null;

async function getAccessToken(cfg) {
  if (tokenCache && tokenCache.expiresAt - Date.now() > 5 * 60_000) return tokenCache.token;

  const res = await request(`https://login.microsoftonline.com/${cfg.tenantId}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      scope: TOKEN_SCOPE,
    }),
  });
  const body = parse(res.text) || {};
  if (!res.ok) {
    const desc = String(body.error_description || body.error || 'không rõ nguyên nhân');
    const hint = /AADSTS7000215|invalid_client/i.test(desc)
      ? 'Client secret sai hoặc đã hết hạn — tạo secret mới trong Azure Portal rồi cập nhật POWERBI_CLIENT_SECRET.'
      : undefined;
    throw new PowerBIError(`Không lấy được token Power BI: ${desc.split('\r')[0]}`, 502, hint);
  }
  tokenCache = { token: body.access_token, expiresAt: Date.now() + Number(body.expires_in || 3600) * 1000 };
  return tokenCache.token;
}

/** Chạy một câu DAX, trả về mảng dòng (key dạng "sale[Cột]"). */
async function executeDax(dax) {
  const { cfg, missing } = getConfig();
  if (missing.length) {
    throw new PowerBIError('Chưa cấu hình Power BI.', 500, `Thiếu biến môi trường: ${missing.join(', ')}`);
  }
  const token = await getAccessToken(cfg);
  const url = `https://api.powerbi.com/v1.0/myorg/groups/${cfg.workspaceId}/datasets/${cfg.datasetId}/executeQueries`;
  const res = await request(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ queries: [{ query: dax }], serializerSettings: { includeNulls: true } }),
  });

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new PowerBIError('Power BI từ chối truy cập dataset.', res.status,
        'Kiểm tra app Service Principal còn là Member của workspace và đã bật "Semantic Model Execute Queries REST API".');
    }
    if (res.status === 429) {
      throw new PowerBIError('Power BI báo quá giới hạn request (40 request/phút).', 429, 'Đợi một phút rồi đồng bộ lại.');
    }
    throw new PowerBIError(`Power BI trả lỗi ${res.status}.`, res.status, res.text.slice(0, 300));
  }
  const json = parse(res.text);
  if (!json) throw new PowerBIError('Power BI trả về dữ liệu không đọc được.', 502);
  return json?.results?.[0]?.tables?.[0]?.rows ?? [];
}

module.exports = { executeDax, isConfigured, getConfig, PowerBIError };
