/**
 * EMVCo QRIS Static-to-Dynamic Converter (Indonesia QRIS Standard).
 *
 * Takes a personal static QRIS string (e.g. from GoPay Merchant, DANA Bisnis, SeaBank, BCA, BRI),
 * switches Point of Initiation Method 010211 -> 010212, injects Tag 54 (Transaction Amount),
 * and recalculates the mandatory Tag 63 CRC-16/CCITT-FALSE checksum.
 */

export function crc16CcittFalse(input: string): string {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= input.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

interface TlvEntry {
  tag: string;
  value: string;
}

function parseTopLevelTlv(payload: string): TlvEntry[] {
  const entries: TlvEntry[] = [];
  let i = 0;
  while (i + 4 <= payload.length) {
    const tag = payload.slice(i, i + 2);
    const lenStr = payload.slice(i + 2, i + 4);
    const len = parseInt(lenStr, 10);
    if (!Number.isFinite(len) || len < 0 || i + 4 + len > payload.length) {
      throw new Error(`Format TLV QRIS tidak valid pada posisi ${i} (tag=${tag})`);
    }
    const value = payload.slice(i + 4, i + 4 + len);
    entries.push({ tag, value });
    i += 4 + len;
  }
  return entries;
}

function serializeTlv(entries: TlvEntry[]): string {
  return entries
    .map(({ tag, value }) => `${tag}${String(value.length).padStart(2, '0')}${value}`)
    .join('');
}

export function convertStaticQrisToDynamic(staticPayload: string, amount: number): string {
  const cleaned = staticPayload.trim();
  if (!cleaned.startsWith('000201')) {
    throw new Error('STATIC_QRIS_PAYLOAD tidak valid (harus diawali 000201).');
  }

  const intAmount = Math.round(amount);
  if (!Number.isFinite(intAmount) || intAmount <= 0) {
    throw new Error('Nominal QRIS harus lebih dari 0.');
  }

  const entries = parseTopLevelTlv(cleaned).filter((e) => e.tag !== '63' && e.tag !== '54');

  // Switch Point of Initiation Method (tag 01): '11' (static) -> '12' (dynamic)
  const poiIndex = entries.findIndex((e) => e.tag === '01');
  if (poiIndex >= 0) {
    entries[poiIndex] = { tag: '01', value: '12' };
  } else {
    entries.splice(1, 0, { tag: '01', value: '12' });
  }

  // Insert Tag 54 (Transaction Amount) right before Tag 58 (Country Code) or at end
  const amountEntry: TlvEntry = { tag: '54', value: String(intAmount) };
  const countryIndex = entries.findIndex((e) => e.tag === '58');
  if (countryIndex >= 0) {
    entries.splice(countryIndex, 0, amountEntry);
  } else {
    entries.push(amountEntry);
  }

  const bodyWithCrcPrefix = `${serializeTlv(entries)}6304`;
  const crc = crc16CcittFalse(bodyWithCrcPrefix);
  return `${bodyWithCrcPrefix}${crc}`;
}
