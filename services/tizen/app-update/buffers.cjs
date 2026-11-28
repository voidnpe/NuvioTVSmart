"use strict";

// Buffer helpers for every runtime the Tizen Web Service has: Node 4.4.3 on
// Tizen 5.5 has no Buffer.alloc/from, and newer Node warns about new Buffer().

var hasModernBuffer = typeof Buffer.alloc === "function";

function alloc(size) {
  if (hasModernBuffer) return Buffer.alloc(size);
  var buffer = new Buffer(size);
  buffer.fill(0);
  return buffer;
}

function fromString(value) {
  return hasModernBuffer ? Buffer.from(value, "utf8") : new Buffer(value, "utf8");
}

function fromBytes(bytes) {
  return hasModernBuffer ? Buffer.from(bytes) : new Buffer(bytes);
}

module.exports = { alloc: alloc, fromBytes: fromBytes, fromString: fromString };
