import type { DataType, Endian } from '../store/appStore';

const scratch = new DataView(new ArrayBuffer(4));

function swap(v: number, size: number): number {
  if (size === 2) return ((v & 0xff) << 8) | ((v >>> 8) & 0xff);
  if (size === 4) return (((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | ((v >>> 24) & 0xff)) >>> 0;
  return v;
}

/** Interpret a raw ITM / DWT payload (little-endian assembled, unsigned) as the configured type. */
export function convertRaw(raw: number, size: number, type: DataType, endian: Endian): number {
  let v = raw >>> 0;
  if (endian === 'be') v = swap(v, size);
  switch (type) {
    case 'uint8':
      return v & 0xff;
    case 'int8':
      return (v << 24) >> 24;
    case 'uint16':
      return v & 0xffff;
    case 'int16':
      return (v << 16) >> 16;
    case 'uint32':
      return v >>> 0;
    case 'int32':
      return v | 0;
    case 'float32':
      scratch.setUint32(0, v >>> 0, true);
      return scratch.getFloat32(0, true);
  }
}
