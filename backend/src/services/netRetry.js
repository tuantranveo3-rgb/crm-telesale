// Thử lại khi đứt mạng giữa Render và Power BI / Turso ("fetch failed", ECONNRESET, 502–504…).
const NET = /fetch failed|other side closed|socket hang up|terminated|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|UND_ERR|HTTP status 50[234]/i;
// Chưa nối được tới máy chủ → chắc chắn lệnh chưa chạy, thử lại lệnh ghi nào cũng an toàn
const NOT_SENT = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT/i;

function describe(err) {
  const parts = [];
  for (let e = err, i = 0; e && i < 5; e = e.cause, i++) parts.push(e.code || '', e.message || '', ...(e.errors || []).map(x => x.code || ''));
  return parts.filter(Boolean).join(' | ');
}
const isNetworkError = (err) => NET.test(describe(err));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** repeatable = chạy lặp lại không gây sai dữ liệu; nếu không thì chỉ thử lại khi lệnh chắc chắn chưa tới nơi. */
async function withRetry(fn, { where, repeatable = true, delays = [500, 2000, 5000] }) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (err) {
      const d = describe(err);
      if (!NET.test(d)) throw err;
      if (i >= delays.length || !(repeatable || NOT_SENT.test(d))) {
        const code = (d.match(/E[A-Z]{4,}|UND_ERR_[A-Z_]+|HTTP status \d+/) || [])[0];
        throw Object.assign(new Error(`Mất kết nối tới ${where}${code ? ` (${code})` : ''}, đã thử ${i + 1} lần. Đợi vài phút rồi thử lại.`), { cause: err });
      }
      console.warn(`↻ ${where}: ${d.slice(0, 160)}, thử lại lần ${i + 1}`);
      await sleep(delays[i]);
    }
  }
}

module.exports = { withRetry, isNetworkError };
