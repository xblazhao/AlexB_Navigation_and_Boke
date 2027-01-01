/** SQL 字面量安全转义（SQL 通过 psql stdin 执行，不经过远端 shell 解析）。 */
export function sql(value) {
    if (value === null || value === undefined) return 'NULL';
    if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    const text = String(value);
    if (text.includes('\u0000')) throw new Error('SQL 字符串不能包含 NUL 字符');
    return "'" + text.replace(/'/g, "''") + "'";
}
