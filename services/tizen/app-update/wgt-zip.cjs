"use strict";

// Minimal ZIP reader and writer for WGT packages in the Tizen Web Service
// runtime (Node 4.4.3 on Tizen 5.5, so no Buffer.from/alloc). Existing entries
// are copied as their compressed bytes: re-signing a package never has to
// recompress it. New entries are stored uncompressed.

var zlib = require("zlib");
var buffers = require("./buffers.cjs");

var LOCAL_HEADER_SIGNATURE = 0x04034b50;
var CENTRAL_HEADER_SIGNATURE = 0x02014b50;
var END_OF_CENTRAL_SIGNATURE = 0x06054b50;
var END_OF_CENTRAL_MIN_BYTES = 22;
var MAX_COMMENT_BYTES = 0xffff;
var FLAG_ENCRYPTED = 0x0001;
var FLAG_DATA_DESCRIPTOR = 0x0008;
var FLAG_UTF8 = 0x0800;
var METHOD_STORE = 0;
var METHOD_DEFLATE = 8;
// 1980-01-01 00:00, the DOS epoch: entries added by Nuvio get a fixed time so
// the same input always produces the same package.
var DOS_DATE_EPOCH = 0x0021;
var DOS_TIME_EPOCH = 0;
// A Nuvio package is about 9 MB packed. These bounds keep a damaged or
// hostile package from taking the service's memory: each entry, and all of
// them together, may declare at most this much unpacked data.
var MAX_ENTRY_BYTES = 64 * 1024 * 1024;
var MAX_TOTAL_BYTES = 200 * 1024 * 1024;

function zipError(message) {
  var error = new Error(message);
  error.code = "UNSUPPORTED_ZIP";
  return error;
}

var crcTable = null;

// crc32(more, crc32(first)) continues a checksum over a stream.
function crc32(buffer, previous) {
  if (!crcTable) {
    crcTable = [];
    for (var n = 0; n < 256; n += 1) {
      var c = n;
      for (var k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  var crc = (Number(previous || 0) ^ 0xffffffff) >>> 0;
  for (var i = 0; i < buffer.length; i += 1) {
    crc = crcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function findEndOfCentralDirectory(buffer) {
  var lowest = Math.max(0, buffer.length - END_OF_CENTRAL_MIN_BYTES - MAX_COMMENT_BYTES);
  for (var offset = buffer.length - END_OF_CENTRAL_MIN_BYTES; offset >= lowest; offset -= 1) {
    if (buffer.readUInt32LE(offset) === END_OF_CENTRAL_SIGNATURE) return offset;
  }
  throw zipError("The package is not a ZIP archive");
}

function readZip(buffer) {
  if (!buffer || buffer.length < END_OF_CENTRAL_MIN_BYTES) {
    throw zipError("The package is not a ZIP archive");
  }
  var end = findEndOfCentralDirectory(buffer);
  var entryCount = buffer.readUInt16LE(end + 10);
  var centralSize = buffer.readUInt32LE(end + 12);
  var centralOffset = buffer.readUInt32LE(end + 16);
  if (
    entryCount === 0xffff ||
    centralSize === 0xffffffff ||
    centralOffset === 0xffffffff ||
    centralOffset + centralSize > end
  ) {
    throw zipError("ZIP64 packages are not supported");
  }

  var entries = [];
  var names = {};
  var totalSize = 0;
  var offset = centralOffset;
  for (var index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(offset) !== CENTRAL_HEADER_SIGNATURE) {
      throw zipError("The ZIP central directory is damaged");
    }
    var flags = buffer.readUInt16LE(offset + 8);
    var method = buffer.readUInt16LE(offset + 10);
    var nameLength = buffer.readUInt16LE(offset + 28);
    var extraLength = buffer.readUInt16LE(offset + 30);
    var commentLength = buffer.readUInt16LE(offset + 32);
    var localOffset = buffer.readUInt32LE(offset + 42);
    var compressedSize = buffer.readUInt32LE(offset + 20);
    var size = buffer.readUInt32LE(offset + 24);
    var name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (flags & FLAG_ENCRYPTED) throw zipError("Encrypted ZIP entries are not supported");
    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
      throw zipError("ZIP compression method " + method + " is not supported");
    }
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      throw zipError("ZIP64 packages are not supported");
    }
    if (buffer.readUInt32LE(localOffset) !== LOCAL_HEADER_SIGNATURE) {
      throw zipError("A ZIP local header is damaged");
    }
    var localNameLength = buffer.readUInt16LE(localOffset + 26);
    var localExtraLength = buffer.readUInt16LE(localOffset + 28);
    var dataStart = localOffset + 30 + localNameLength + localExtraLength;
    // One meaning per name: the TV's installer may read another entry than
    // the one checked here when a name repeats or differs between headers,
    // and a name must stay inside the package.
    if (
      localNameLength !== nameLength ||
      buffer.toString("utf8", localOffset + 30, localOffset + 30 + localNameLength) !== name
    ) {
      throw zipError("A ZIP entry has two names");
    }
    if (
      !name ||
      Object.prototype.hasOwnProperty.call(names, name) ||
      /^[\/\\]|\\|(^|\/)\.\.(\/|$)/.test(name)
    ) {
      throw zipError("A ZIP entry name is unsafe");
    }
    names[name] = true;
    totalSize += size;
    if (size > MAX_ENTRY_BYTES || totalSize > MAX_TOTAL_BYTES) {
      throw zipError("The package is too large");
    }
    if (dataStart + compressedSize > buffer.length) {
      throw zipError("A ZIP entry is cut short");
    }
    entries.push({
      name: name,
      flags: flags,
      method: method,
      modTime: buffer.readUInt16LE(offset + 12),
      modDate: buffer.readUInt16LE(offset + 14),
      crc32: buffer.readUInt32LE(offset + 16),
      versionMadeBy: buffer.readUInt16LE(offset + 4),
      externalAttributes: buffer.readUInt32LE(offset + 38),
      directory: name.charAt(name.length - 1) === "/",
      compressedSize: compressedSize,
      size: size,
      raw: buffer.slice(dataStart, dataStart + compressedSize)
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

// The entry's bytes. maxOutputLength stops a runtime that knows it (Node
// 14.10 and later) at the declared size; checkArchive() bounds the others.
function inflateEntry(entry) {
  var data =
    entry.method === METHOD_STORE
      ? entry.raw
      : zlib.inflateRawSync(entry.raw, { maxOutputLength: Math.max(1, entry.size) });
  if (data.length !== entry.size) throw zipError("A ZIP entry is damaged");
  return data;
}

// Unpacks every entry once as a stream, keeping only a checksum, and calls
// back with an error unless each entry unpacks to exactly its declared size
// and CRC. A package that unpacks to more than it declares (a ZIP bomb) is
// refused without holding its output, also on Node 4, so the synchronous
// inflateEntry() calls afterwards (verify, sign) stay within MAX_TOTAL_BYTES.
function checkArchive(buffer, callback) {
  var entries;
  try {
    entries = readZip(buffer);
  } catch (error) {
    callback(error);
    return;
  }
  var index = 0;
  function damaged() {
    return zipError("A ZIP entry is damaged");
  }
  function next() {
    while (index < entries.length && entries[index].method === METHOD_STORE) {
      var stored = entries[index];
      index += 1;
      if (stored.raw.length !== stored.size || crc32(stored.raw) !== stored.crc32) {
        callback(damaged());
        return;
      }
    }
    if (index >= entries.length) {
      callback(null);
      return;
    }
    var entry = entries[index];
    index += 1;
    var inflater = zlib.createInflateRaw();
    var size = 0;
    var crc = 0;
    var done = false;
    function finish(error) {
      if (done) return;
      done = true;
      if (!error) {
        next();
        return;
      }
      inflater.removeAllListeners("data");
      inflater.removeAllListeners("end");
      inflater.on("error", function () {});
      try {
        inflater.close();
      } catch (_) {
        // Already closed.
      }
      callback(error);
    }
    inflater.on("data", function (chunk) {
      size += chunk.length;
      if (size > entry.size) {
        finish(zipError("A ZIP entry unpacks to more than it declares"));
        return;
      }
      crc = crc32(chunk, crc);
    });
    inflater.on("error", function () {
      finish(damaged());
    });
    inflater.on("end", function () {
      finish(size === entry.size && crc === entry.crc32 ? null : damaged());
    });
    inflater.end(entry.raw);
  }
  next();
}

function normalizeEntry(entry) {
  if (entry.data) {
    return {
      name: entry.name,
      flags: FLAG_UTF8,
      method: METHOD_STORE,
      modTime: DOS_TIME_EPOCH,
      modDate: DOS_DATE_EPOCH,
      crc32: crc32(entry.data),
      versionMadeBy: 20,
      externalAttributes: 0,
      compressedSize: entry.data.length,
      size: entry.data.length,
      raw: entry.data
    };
  }
  return {
    name: entry.name,
    // Sizes and CRC are written in the local header, so a data descriptor
    // would only repeat them.
    flags: (entry.flags || 0) & ~FLAG_DATA_DESCRIPTOR,
    method: entry.method,
    modTime: entry.modTime || DOS_TIME_EPOCH,
    modDate: entry.modDate || DOS_DATE_EPOCH,
    crc32: entry.crc32,
    versionMadeBy: entry.versionMadeBy || 20,
    externalAttributes: entry.externalAttributes || 0,
    compressedSize: entry.raw.length,
    size: entry.size,
    raw: entry.raw
  };
}

function writeZip(inputEntries) {
  var parts = [];
  var central = [];
  var offset = 0;
  inputEntries.map(normalizeEntry).forEach(function (entry) {
    var name = buffers.fromString(entry.name);
    var local = buffers.alloc(30);
    local.writeUInt32LE(LOCAL_HEADER_SIGNATURE, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.flags, 6);
    local.writeUInt16LE(entry.method, 8);
    local.writeUInt16LE(entry.modTime, 10);
    local.writeUInt16LE(entry.modDate, 12);
    local.writeUInt32LE(entry.crc32, 14);
    local.writeUInt32LE(entry.compressedSize, 18);
    local.writeUInt32LE(entry.size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    var header = buffers.alloc(46);
    header.writeUInt32LE(CENTRAL_HEADER_SIGNATURE, 0);
    header.writeUInt16LE(entry.versionMadeBy, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(entry.flags, 8);
    header.writeUInt16LE(entry.method, 10);
    header.writeUInt16LE(entry.modTime, 12);
    header.writeUInt16LE(entry.modDate, 14);
    header.writeUInt32LE(entry.crc32, 16);
    header.writeUInt32LE(entry.compressedSize, 20);
    header.writeUInt32LE(entry.size, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(entry.externalAttributes, 38);
    header.writeUInt32LE(offset, 42);

    parts.push(local, name, entry.raw);
    central.push(header, name);
    offset += local.length + name.length + entry.raw.length;
  });

  var centralBuffer = Buffer.concat(central);
  var end = buffers.alloc(END_OF_CENTRAL_MIN_BYTES);
  end.writeUInt32LE(END_OF_CENTRAL_SIGNATURE, 0);
  end.writeUInt16LE(inputEntries.length, 8);
  end.writeUInt16LE(inputEntries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  parts.push(centralBuffer, end);
  return Buffer.concat(parts);
}

module.exports = {
  MAX_TOTAL_BYTES: MAX_TOTAL_BYTES,
  checkArchive: checkArchive,
  crc32: crc32,
  inflateEntry: inflateEntry,
  readZip: readZip,
  writeZip: writeZip
};
