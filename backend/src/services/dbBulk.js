// Ghi nhiều dòng theo lô. Với Turso (DB từ xa) mỗi lệnh riêng lẻ là một lần gọi mạng,
// ghi hàng chục nghìn dòng từng lệnh sẽ mất hàng chục phút; gom lô thì chỉ vài giây.
// INSERT thường chỉ thử lại khi bảng có khóa chính theo dữ liệu; bảng id tự tăng thì truyền { repeatable: false }.
async function bulk(db, sql, rowsArgs, { size = 200, repeatable = true } = {}) {
  for (let i = 0; i < rowsArgs.length; i += size) {
    const chunk = rowsArgs.slice(i, i + size).map(args => [sql, args]);
    await db.batch(chunk, { repeatable });
  }
}

module.exports = { bulk };
