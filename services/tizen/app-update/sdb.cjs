"use strict";

// Runs one shell command on the TV's own sdbd (127.0.0.1:26101), which
// accepts the connection when Developer Mode is on with Host PC IP
// 127.0.0.1. sdbd speaks the ADB wire format: 24-byte little-endian headers
// (command, arg0, arg1, data length, byte-sum checksum, command ^ 0xffffffff)
// and the CNXN/OPEN/OKAY/WRTE/CLSE exchange. Version 0x01000000, max data
// 4096 and the "host::" banner are the values TizenBrew Installer uses
// through adbhost 0.0.2.

var net = require("net");
var buffers = require("./buffers.cjs");

var DEFAULT_HOST = "127.0.0.1";
var DEFAULT_PORT = 26101;
var DEFAULT_TIMEOUT_MS = 60000;
var ADB_VERSION = 0x01000000;
var ADB_MAX_DATA = 4096;
var LOCAL_ID = 1;

function commandCode(name) {
  return (
    (name.charCodeAt(0) |
      (name.charCodeAt(1) << 8) |
      (name.charCodeAt(2) << 16) |
      (name.charCodeAt(3) << 24)) >>>
    0
  );
}

var CNXN = commandCode("CNXN");
var OPEN = commandCode("OPEN");
var OKAY = commandCode("OKAY");
var WRTE = commandCode("WRTE");
var CLSE = commandCode("CLSE");

function nulTerminated(text) {
  return Buffer.concat([buffers.fromString(text), buffers.fromBytes([0])]);
}

function encodePacket(command, arg0, arg1, data) {
  var body = data || buffers.alloc(0);
  var header = buffers.alloc(24);
  var checksum = 0;
  for (var i = 0; i < body.length; i += 1) checksum = (checksum + body[i]) >>> 0;
  header.writeUInt32LE(command, 0);
  header.writeUInt32LE(arg0 >>> 0, 4);
  header.writeUInt32LE(arg1 >>> 0, 8);
  header.writeUInt32LE(body.length, 12);
  header.writeUInt32LE(checksum, 16);
  header.writeUInt32LE((command ^ 0xffffffff) >>> 0, 20);
  return Buffer.concat([header, body]);
}

function sdbError(code, message) {
  var error = new Error(message);
  error.code = code;
  return error;
}

// sdbd resets a connection that arrives while it is still closing the
// previous one, before it accepts the command, so such a connection is
// retried after a pause; a command it accepted is never sent twice.
var RETRY_ATTEMPTS = 3;
var RETRY_DELAY_MS = 400;
// How long a finished session may take to close before the caller goes on.
var CLOSE_WAIT_MS = 1000;

// One connection running one command. Calls back with (error, output,
// accepted), where accepted tells whether sdbd took the command.
function runSession(command, settings, callback) {
  var output = "";
  var remoteId = 0;
  var pending = buffers.alloc(0);
  var finished = false;
  var called = false;
  var result = null;
  var socket = net.connect({
    host: settings.host || DEFAULT_HOST,
    port: settings.port || DEFAULT_PORT
  });

  function report() {
    if (called) return;
    called = true;
    clearTimeout(closeTimer);
    callback(result.error, output, result.accepted);
  }
  var closeTimer = null;

  var timer = setTimeout(function () {
    finish(sdbError("SDB_TIMEOUT", "The TV did not finish the command in time"));
  }, settings.timeoutMs || DEFAULT_TIMEOUT_MS);

  function finish(error) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    socket.removeAllListeners("data");
    result = { error: error || null, accepted: remoteId !== 0 };
    if (error) {
      socket.destroy();
      report();
      return;
    }
    // Close the way sdbd expects, and let it finish before the next command.
    if (remoteId) socket.write(encodePacket(CLSE, LOCAL_ID, remoteId));
    socket.end();
    closeTimer = setTimeout(function () {
      socket.destroy();
      report();
    }, CLOSE_WAIT_MS);
  }

  function onPacket(type, arg0, data) {
    if (type === CNXN) {
      socket.write(encodePacket(OPEN, LOCAL_ID, 0, nulTerminated("shell:" + command)));
    } else if (type === OKAY) {
      remoteId = arg0;
    } else if (type === WRTE) {
      remoteId = arg0;
      output += data.toString("utf8");
      socket.write(encodePacket(OKAY, LOCAL_ID, remoteId));
      if (settings.doneMarker && settings.doneMarker.test(output)) finish(null);
    } else if (type === CLSE) {
      finish(null);
    }
  }

  socket.on("connect", function () {
    socket.write(encodePacket(CNXN, ADB_VERSION, ADB_MAX_DATA, nulTerminated("host::")));
  });
  socket.on("data", function (chunk) {
    pending = Buffer.concat([pending, chunk]);
    while (!finished && pending.length >= 24) {
      var length = pending.readUInt32LE(12);
      if (pending.length < 24 + length) return;
      var packetCommand = pending.readUInt32LE(0);
      var arg0 = pending.readUInt32LE(4);
      var data = pending.slice(24, 24 + length);
      pending = pending.slice(24 + length);
      onPacket(packetCommand, arg0, data);
    }
  });
  socket.on("error", function (error) {
    if (finished) return;
    var refused = error && (error.code === "ECONNREFUSED" || error.code === "EHOSTUNREACH");
    finish(
      sdbError(
        refused ? "SDB_UNREACHABLE" : "SDB_CLOSED",
        refused
          ? "The TV's sdbd is not reachable on this TV"
          : "The connection to the TV's sdbd failed: " + error.message
      )
    );
  });
  socket.on("close", function () {
    if (finished) {
      report();
      return;
    }
    finish(sdbError("SDB_CLOSED", "The TV's sdbd closed the connection"));
  });
}

// options: { host, port, timeoutMs, doneMarker }. doneMarker is a RegExp for
// commands that keep the stream open after they finish, such as
// vd_appinstall, which ends its output with "spend time for wascmd ...".
function sdbShell(command, options, callback) {
  var settings = options || {};
  var attempt = 0;
  function run() {
    attempt += 1;
    runSession(command, settings, function (error, output, accepted) {
      if (error && error.code === "SDB_CLOSED" && !accepted && attempt < RETRY_ATTEMPTS) {
        setTimeout(run, RETRY_DELAY_MS);
        return;
      }
      callback(error, output, accepted);
    });
  }
  run();
}

// vd_appinstall and vd_appuninstall end with one of these lines; the
// patterns and codes are the ones NuvioTVSmart-Installer reads.
var PACKAGE_COMMAND_DONE =
  /spend time|install failed|uninstall failed|download failed|check certificate error|invalid certificate chain/i;
// The result line in full: sdbd can split it over two WRTE packets, and the
// code after "install failed" is in its second half.
var PACKAGE_COMMAND_DONE_LINE = new RegExp(
  "(?:" + PACKAGE_COMMAND_DONE.source + ")[^\\n]*\\n",
  "i"
);
var FAILED_LINE =
  /install failed|uninstall failed|download failed|check certificate error|invalid certificate chain|error/i;

function parsePackageOutput(output) {
  var text = String(output || "");
  var failedLine = text
    .split(/\r?\n/)
    .map(function (line) {
      return line.trim();
    })
    .filter(function (line) {
      return FAILED_LINE.test(line);
    })[0];
  if (!failedLine) {
    return PACKAGE_COMMAND_DONE.test(text)
      ? { ok: true, code: null, line: "" }
      : { ok: false, code: "INSTALL_FAILED", line: "no result from the TV" };
  }
  var code = "INSTALL_FAILED";
  // "install failed[118, -11], reason: Author certificate not match": the
  // update is signed by another author than the installed app.
  if (/author certificate not match|install failed\s*\[\s*118\s*,\s*-11\s*\]/i.test(text)) {
    code = "INSTALL_REFUSED_AUTHOR";
  } else if (/install failed\s*\[\s*(?:118019|118\s*,\s*-?19)\s*\]/i.test(text)) {
    code = "INSTALL_REFUSED_PLATFORM";
  } else if (
    /install failed\s*\[\s*(?:118012|118(?:\s*,[^\]]*)?)\s*\]/i.test(text) ||
    /check certificate error|invalid certificate chain|author/i.test(text)
  ) {
    code = "INSTALL_REFUSED_CERT";
  } else if (/download failed\s*\[\s*16\s*\]/i.test(text)) {
    code = "INSTALL_STAGING_FAILED";
  }
  return { ok: false, code: code, line: failedLine };
}

// Runs vd_appinstall/vd_appuninstall/was_execute and reads the result line.
function packageCommand(command, options, callback) {
  var settings = {};
  Object.keys(options || {}).forEach(function (key) {
    settings[key] = options[key];
  });
  settings.doneMarker = PACKAGE_COMMAND_DONE_LINE;
  sdbShell(command, settings, function (error, output, accepted) {
    if (error) {
      callback(error, {
        ok: false,
        code: error.code,
        line: error.message,
        output: output,
        accepted: Boolean(accepted)
      });
      return;
    }
    var result = parsePackageOutput(output);
    result.output = output;
    result.accepted = true;
    callback(null, result);
  });
}

module.exports = {
  packageCommand: packageCommand,
  parsePackageOutput: parsePackageOutput,
  sdbShell: sdbShell
};
