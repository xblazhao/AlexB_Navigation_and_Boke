import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date) {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = year === date.getFullYear() ? date.getMonth() + 1 : 1;
  const day = year === date.getFullYear() ? date.getDate() : 1;
  const dosTime = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((Math.floor(date.getSeconds() / 2)) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function assertSafeEntryName(rawName) {
  if (typeof rawName !== 'string' || !rawName) throw new Error('ZIP 条目名称不能为空');
  if (rawName.includes('\0')) throw new Error(`ZIP 条目名称包含非法空字符：${rawName}`);
  const norm = rawName.replace(/\\/g, '/');
  if (norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)) {
    throw new Error(`不安全的 ZIP 路径（禁止绝对路径或盘符路径）：${rawName}`);
  }
  const parts = norm.split('/');
  if (parts.some((p) => p === '..')) {
    throw new Error(`不安全的 ZIP 路径（禁止 .. 目录穿越）：${rawName}`);
  }
  return norm;
}

export function zipSync(entries) {
  if (!Array.isArray(entries)) throw new Error('zipSync 参数必须是数组');
  if (entries.length >= 0xffff) throw new Error('ZIP 条目数量超出普通 ZIP 支持范围');

  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const { dosTime, dosDate } = toDosDateTime(new Date());

  for (const entry of entries) {
    const name = assertSafeEntryName(entry.name);
    if (name.endsWith('/')) {
      // 目录项仅写 local + central，data 为空
    }
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8');
    if (data.length >= 0xffffffff) throw new Error(`单文件过大，超出普通 ZIP 限制：${name}`);
    const useStore = entry.store === true || name.endsWith('/');
    const method = useStore ? 0 : 8;
    const compressed = useStore ? data : zlib.deflateRawSync(data, { level: 6 });
    const crc = crc32(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const flags = 0x0800; // UTF-8 文件名

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(name.endsWith('/') ? 0x10 : 0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

export function unzipSync(buffer, options = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (buf.length < 22) throw new Error('无效的 ZIP 文件：文件长度不足');

  const maxEntries = options.maxEntries ?? 5000;
  const maxTotalBytes = options.maxTotalBytes ?? 200 * 1024 * 1024;
  const maxFileBytes = options.maxFileBytes ?? options.maxSingleFileBytes ?? maxTotalBytes;

  let eocdOffset = -1;
  const minPos = Math.max(0, buf.length - 22 - 65535);
  for (let pos = buf.length - 22; pos >= minPos; pos--) {
    if (buf.readUInt32LE(pos) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error('无效的 ZIP 文件：未找到中央目录结束记录（EOCD）');

  const diskNum = buf.readUInt16LE(eocdOffset + 4);
  const cdDisk = buf.readUInt16LE(eocdOffset + 6);
  const entriesOnDisk = buf.readUInt16LE(eocdOffset + 8);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (diskNum !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new Error('不支持多磁盘分卷 ZIP 文件');
  }
  if (totalEntries === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error('暂不支持 ZIP64 格式压缩包');
  }
  if (totalEntries > maxEntries) {
    throw new Error(`ZIP 条目数量超出限制（最多 ${maxEntries} 个）`);
  }
  if (cdOffset + cdSize > buf.length) {
    throw new Error('损坏的 ZIP 文件：中央目录越界');
  }

  const results = [];
  let cursor = cdOffset;
  let totalBytes = 0;
  let fileCount = 0;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('损坏的 ZIP 文件：中央目录条目头无效');
    }
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const crc = buf.readUInt32LE(cursor + 16);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);

    if (cursor + 46 + nameLen + extraLen + commentLen > buf.length) {
      throw new Error('损坏的 ZIP 文件：中央目录条目长度越界');
    }
    const nameRaw = buf.toString('utf8', cursor + 46, cursor + 46 + nameLen);
    cursor += 46 + nameLen + extraLen + commentLen;

    if (!nameRaw || nameRaw.endsWith('/') || nameRaw.endsWith('\\')) continue; // 跳过目录项
    const name = assertSafeEntryName(nameRaw);

    if (flags & 0x0001) throw new Error(`不支持加密的 ZIP 条目：${name}`);
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error(`条目 ${name} 使用了不支持的 ZIP64 扩展`);
    }
    if (method !== 0 && method !== 8) {
      throw new Error(`ZIP 条目使用了不支持的压缩方式 (${method})：${name}`);
    }
    if (uncompSize > maxFileBytes) {
      throw new Error(`ZIP 单文件解压体积超出限制：${name}`);
    }
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`损坏的 ZIP 文件：本地文件头无效（${name}）`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > buf.length) {
      throw new Error(`损坏的 ZIP 文件：条目数据越界（${name}）`);
    }

    const compData = buf.subarray(dataStart, dataStart + compSize);
    let data;
    try {
      if (method === 0) {
        data = Buffer.from(compData);
      } else {
        data = zlib.inflateRawSync(compData, { maxOutputLength: Math.min(maxFileBytes, uncompSize + 1024 * 1024) + 1 });
      }
    } catch (err) {
      throw new Error(`ZIP 解压失败（${name}）：${err.message}`);
    }

    if (data.length > maxFileBytes) throw new Error(`ZIP 单文件解压体积超出限制：${name}`);
    if (data.length !== uncompSize) {
      throw new Error(`ZIP 条目解压大小与记录不符：${name}`);
    }
    totalBytes += data.length;
    if (totalBytes > maxTotalBytes) {
      throw new Error(`ZIP 解压总体积超出限制（最大 ${Math.round(maxTotalBytes / 1024 / 1024)} MB）`);
    }
    if (crc32(data) !== crc) {
      throw new Error(`ZIP 条目 CRC32 校验失败（文件可能损坏）：${name}`);
    }

    fileCount++;
    if (fileCount > maxEntries) throw new Error(`ZIP 文件条目数量超出限制（最多 ${maxEntries} 个）`);
    results.push({ name, data });
  }

  return results;
}
