/** Ancho y alto de una imagen PNG, GIF, JPEG o WebP leyendo solo sus cabeceras; null si no se reconoce. */
export type Size = { width: number; height: number };

export function imageSize(buf: Buffer): Size | null {
  try {
    if (buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    const head = buf.toString("latin1", 0, 16);
    if (head.startsWith("GIF8")) return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return webpSize(buf, head.slice(12, 16));
    if (buf.readUInt16BE(0) === 0xffd8) return jpegSize(buf);
  } catch {
    // Archivo truncado: sin dimensiones.
  }
  return null;
}

function webpSize(buf: Buffer, chunk: string): Size | null {
  if (chunk === "VP8X") return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  if (chunk === "VP8 ") return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  if (chunk === "VP8L") {
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return null;
}

function jpegSize(buf: Buffer): Size | null {
  let pos = 2;
  while (pos < buf.length) {
    if (buf[pos] !== 0xff) return null;
    const marker = buf[pos + 1];
    if (marker === 0xff) {
      pos += 1; // relleno
      continue;
    }
    // SOF0-SOF15, salvo DHT (C4), JPG (C8) y DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: buf.readUInt16BE(pos + 7), height: buf.readUInt16BE(pos + 5) };
    }
    pos += 2 + buf.readUInt16BE(pos + 2);
  }
  return null;
}
