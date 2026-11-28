"use strict";

// File writes under /home/owner/share, which every app of this user can
// write to. Another app could leave a symbolic link where Nuvio writes, so
// a file is never written through an existing name: it is created fresh
// beside the target with O_EXCL (which refuses any existing entry, a link
// included) and renamed over the target, which replaces a link instead of
// following it. A folder that is a link is refused.

var fs = require("fs");
var path = require("path");
var buffers = require("./buffers.cjs");

var DEFAULT_FILE_MODE = 438; // 0666, less the umask, as fs.writeFileSync
var counter = 0;

function removeFile(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch (_) {
    // Already gone.
  }
}

function ensureDir(dir) {
  try {
    fs.mkdirSync(path.dirname(dir));
  } catch (_) {
    // The parent usually exists already.
  }
  try {
    fs.mkdirSync(dir);
  } catch (error) {
    if (!error || error.code !== "EEXIST") throw error;
  }
  if (!fs.lstatSync(dir).isDirectory()) {
    var notDir = new Error(dir + " is not a folder");
    notDir.code = "ENOTDIR";
    throw notDir;
  }
}

// Creates filePath for writing, refusing anything already there.
function openNew(filePath, mode) {
  return fs.openSync(filePath, "wx", mode === undefined ? DEFAULT_FILE_MODE : mode);
}

// Writes data (a Buffer or a string) to filePath as a new file, then
// renames it into place.
function writeFile(filePath, data, mode) {
  var buffer = Buffer.isBuffer(data) ? data : buffers.fromString(String(data));
  counter += 1;
  var temporary = filePath + ".new-" + process.pid + "-" + counter;
  removeFile(temporary);
  var fd = openNew(temporary, mode);
  try {
    var offset = 0;
    while (offset < buffer.length) {
      offset += fs.writeSync(fd, buffer, offset, buffer.length - offset, null);
    }
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temporary, filePath);
  } catch (error) {
    if (fd !== null) fs.closeSync(fd);
    removeFile(temporary);
    throw error;
  }
}

module.exports = {
  ensureDir: ensureDir,
  openNew: openNew,
  removeFile: removeFile,
  writeFile: writeFile
};
