const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p as string, "latin1"))));

const ftyp = (brand: string) => bytes([0, 0, 0, 24], `ftyp${brand}`, [0, 0, 0, 0]);

export const samples = {
  allowed: {
    "application/pdf": bytes("%PDF-1.7\n"),
    "image/jpeg": bytes([0xff, 0xd8, 0xff, 0xe0]),
    "image/png": bytes([0x89], "PNG\r\n", [0x1a, 0x0a]),
    "image/webp": bytes("RIFF", [1, 0, 0, 0], "WEBPVP8 "),
    "image/heic": ftyp("heic"),
    "image/heif": ftyp("mif1"),
  },
  rejected: {
    "exe": bytes("MZ", [0x90, 0, 3, 0]),
    "html": bytes("<!DOCTYPE html><script>alert(1)</script>"),
    "mp4": ftyp("isom"),
    "wav": bytes("RIFF", [1, 0, 0, 0], "WAVEfmt "),
    "빈 파일": new Uint8Array(0),
    "잘린 PNG": bytes([0x89], "PNG"),
  },
};
