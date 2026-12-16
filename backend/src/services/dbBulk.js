// Ghi nhiều dòng theo lô. Với Turso (DB từ xa) mỗi lệnh riêng lẻ là một lần gọi mạng,
// ghi hàng chục nghìn dòng từng lệnh sẽ mất hàng chục phút; gom lô thì chỉ vài giây.
async function bulk(db, sql, rowsArgs, size = 200) {
  for (let i = 0; i < rowsArgs.length; i += size) {
    const chunk = rowsArgs.slice(i, i + size).map(args => [sql, args]);
    await db.batch(chunk);
  }
}

module.exports = { bulk };
