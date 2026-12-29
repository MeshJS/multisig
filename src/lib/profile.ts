import { base32nopad, base58 } from "@scure/base";

export const DISPLAY_NAME_LIMIT = 128;
export const BIO_LIMIT = 160;

// Pinata image uploads use SHA-256 with DAG-PB (CIDv0/v1) or raw (CIDv1).
// Accept only a canonical content ID, never a URL, path or arbitrary codec.
export function isAvatarCid(cid: string): boolean {
  try {
    if (/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(cid)) {
      const bytes = base58.decode(cid);
      return bytes.length === 34 && bytes[0] === 0x12 && bytes[1] === 32;
    }
    if (!/^b[a-z2-7]{58}$/.test(cid)) return false;
    const bytes = base32nopad.decode(cid.slice(1).toUpperCase());
    return (
      bytes.length === 36 &&
      bytes[0] === 1 &&
      (bytes[1] === 0x70 || bytes[1] === 0x55) &&
      bytes[2] === 0x12 &&
      bytes[3] === 32
    );
  } catch {
    return false;
  }
}
