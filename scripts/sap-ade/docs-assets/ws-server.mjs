// Minimal RFC 6455 WebSocket upgrade server for local synthetic mocks (zero external deps).
import * as NodeCrypto from "node:crypto";

const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeFrame(opcode, payloadBuffer) {
  const payload = Buffer.isBuffer(payloadBuffer) ? payloadBuffer : Buffer.from(payloadBuffer);
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = length;
  } else if (length < 65_536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

function tryDecodeFrame(buffer) {
  if (buffer.length < 2) return null;
  const firstByte = buffer[0];
  const secondByte = buffer[1];
  const fin = (firstByte & 0x80) !== 0;
  const opcode = firstByte & 0x0f;
  const masked = (secondByte & 0x80) !== 0;
  let payloadLength = secondByte & 0x7f;
  let offset = 2;

  if (payloadLength === 126) {
    if (buffer.length < offset + 2) return null;
    payloadLength = buffer.readUInt16BE(offset);
    offset += 2;
  } else if (payloadLength === 127) {
    if (buffer.length < offset + 8) return null;
    const bigLen = buffer.readBigUInt64BE(offset);
    if (bigLen > BigInt(64 * 1024 * 1024)) {
      throw new Error("WebSocket frame exceeds mock server buffer limit");
    }
    payloadLength = Number(bigLen);
    offset += 8;
  }

  let maskKey = null;
  if (masked) {
    if (buffer.length < offset + 4) return null;
    maskKey = buffer.subarray(offset, offset + 4);
    offset += 4;
  }

  if (buffer.length < offset + payloadLength) return null;
  const payload = Buffer.allocUnsafe(payloadLength);
  buffer.copy(payload, 0, offset, offset + payloadLength);
  if (maskKey) {
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] ^= maskKey[i & 3];
    }
  }

  return {
    fin,
    opcode,
    payload,
    rest: buffer.subarray(offset + payloadLength),
  };
}

export function acceptWebSocketUpgrade(req, socket, head) {
  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string" || key.length === 0) {
    socket.destroy();
    return null;
  }

  const accept = NodeCrypto.createHash("sha1").update(`${key}${WS_MAGIC_GUID}`).digest("base64");

  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "\r\n",
    ].join("\r\n"),
  );
  socket.setNoDelay(true);

  let closed = false;
  let incoming = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
  let fragmentedOpcode = null;
  let fragmentChunks = [];
  const messageHandlers = new Set();
  const closeHandlers = new Set();

  const emitClose = () => {
    if (closed) return;
    closed = true;
    for (const handler of closeHandlers) {
      handler();
    }
  };

  const ws = {
    get closed() {
      return closed;
    },
    sendText(text) {
      if (closed || socket.destroyed) return;
      socket.write(encodeFrame(0x1, Buffer.from(text, "utf8")));
    },
    sendJson(value) {
      ws.sendText(JSON.stringify(value));
    },
    close(code = 1000) {
      if (closed) return;
      const body = Buffer.allocUnsafe(2);
      body.writeUInt16BE(code, 0);
      try {
        socket.write(encodeFrame(0x8, body));
      } catch {
        // Socket already closed.
      }
      socket.end();
      emitClose();
    },
    onMessage(handler) {
      messageHandlers.add(handler);
      return () => messageHandlers.delete(handler);
    },
    onClose(handler) {
      closeHandlers.add(handler);
      return () => closeHandlers.delete(handler);
    },
  };

  const processBuffer = () => {
    while (!closed) {
      let frame;
      try {
        frame = tryDecodeFrame(incoming);
      } catch {
        ws.close(1009);
        return;
      }
      if (!frame) return;
      incoming = frame.rest;

      if (frame.opcode === 0x8) {
        ws.close(1000);
        return;
      }
      if (frame.opcode === 0x9) {
        if (!socket.destroyed) {
          socket.write(encodeFrame(0xa, frame.payload));
        }
        continue;
      }
      if (frame.opcode === 0xa) {
        continue;
      }

      if (frame.opcode === 0x0) {
        fragmentChunks.push(frame.payload);
        if (frame.fin && fragmentedOpcode === 0x1) {
          const text = Buffer.concat(fragmentChunks).toString("utf8");
          fragmentedOpcode = null;
          fragmentChunks = [];
          for (const handler of messageHandlers) {
            handler(text);
          }
        }
        continue;
      }

      if (frame.opcode === 0x1) {
        if (frame.fin) {
          const text = frame.payload.toString("utf8");
          for (const handler of messageHandlers) {
            handler(text);
          }
        } else {
          fragmentedOpcode = 0x1;
          fragmentChunks = [frame.payload];
        }
      }
    }
  };

  socket.on("data", (chunk) => {
    incoming = incoming.length > 0 ? Buffer.concat([incoming, chunk]) : Buffer.from(chunk);
    processBuffer();
  });
  socket.on("close", emitClose);
  socket.on("error", emitClose);

  if (incoming.length > 0) {
    queueMicrotask(processBuffer);
  }

  return ws;
}
