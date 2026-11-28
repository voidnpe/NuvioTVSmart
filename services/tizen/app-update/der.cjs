"use strict";

// The few DER encoders a certificate signing request needs.

var buffers = require("./buffers.cjs");

function encodeLength(length) {
  if (length < 0x80) return buffers.fromBytes([length]);
  var bytes = [];
  for (var rest = length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest & 0xff);
  return buffers.fromBytes([0x80 | bytes.length].concat(bytes));
}

function tlv(tag, content) {
  return Buffer.concat([buffers.fromBytes([tag]), encodeLength(content.length), content]);
}

function sequence(items) {
  return tlv(0x30, Buffer.concat(items));
}

function set(items) {
  return tlv(0x31, Buffer.concat(items));
}

// Non-negative integers small enough for a JavaScript number.
function integer(value) {
  var bytes = [];
  for (var rest = value; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest & 0xff);
  if (!bytes.length || bytes[0] & 0x80) bytes.unshift(0);
  return tlv(0x02, buffers.fromBytes(bytes));
}

function objectIdentifier(dotted) {
  var parts = dotted.split(".").map(Number);
  var bytes = [parts[0] * 40 + parts[1]];
  parts.slice(2).forEach(function (part) {
    var chunk = [part & 0x7f];
    for (var rest = Math.floor(part / 128); rest > 0; rest = Math.floor(rest / 128)) {
      chunk.unshift((rest & 0x7f) | 0x80);
    }
    bytes = bytes.concat(chunk);
  });
  return tlv(0x06, buffers.fromBytes(bytes));
}

function printableString(text) {
  return tlv(0x13, buffers.fromString(text));
}

function ia5String(text) {
  return tlv(0x16, buffers.fromString(text));
}

function nullValue() {
  return buffers.fromBytes([0x05, 0x00]);
}

function bitString(bytes) {
  return tlv(0x03, Buffer.concat([buffers.fromBytes([0]), bytes]));
}

function octetString(bytes) {
  return tlv(0x04, bytes);
}

// [n] tagged content: constructed for structures, primitive for strings.
function contextTag(number, content, constructed) {
  return tlv((constructed ? 0xa0 : 0x80) | number, content);
}

module.exports = {
  bitString: bitString,
  contextTag: contextTag,
  ia5String: ia5String,
  integer: integer,
  nullValue: nullValue,
  objectIdentifier: objectIdentifier,
  octetString: octetString,
  printableString: printableString,
  sequence: sequence,
  set: set
};
