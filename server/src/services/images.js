/**
 * Upload checks for clinic images. The file's own bytes decide its type (not its name or the
 * browser's label), SVG is refused because it can carry scripts, and each kind has a size limit.
 */
export const LIMITS = {
  logo: { max: 1024 * 1024, types: ['image/png', 'image/jpeg', 'image/webp'] },
  favicon: { max: 200 * 1024, types: ['image/png', 'image/x-icon'] },
  banner: { max: 3 * 1024 * 1024, types: ['image/png', 'image/jpeg', 'image/webp'] },
  doctor: { max: 1024 * 1024, types: ['image/png', 'image/jpeg', 'image/webp'] },
  signature: { max: 300 * 1024, types: ['image/png', 'image/jpeg', 'image/webp'] },
  patient: { max: 1024 * 1024, types: ['image/png', 'image/jpeg', 'image/webp'] },
  staff: { max: 1024 * 1024, types: ['image/png', 'image/jpeg', 'image/webp'] },
  radiology: { max: 8 * 1024 * 1024, types: ['image/png', 'image/jpeg', 'image/webp'] },
  document: { max: 5 * 1024 * 1024, types: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'] },
};

const kb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(0)} MB` : `${Math.round(n / 1024)} KB`);
const label = { 'image/png': 'PNG', 'image/jpeg': 'JPG', 'image/webp': 'WebP', 'image/x-icon': 'ICO', 'application/pdf': 'PDF' };

/** Detects the real image type from the first bytes. */
export function sniffImage(bytes) {
  const b = bytes;
  if (!b || b.length < 12) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  if (b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x01 && b[3] === 0x00) return 'image/x-icon';
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) return 'application/pdf'; // %PDF-
  return null;
}

/**
 * @returns {{ ok: true, mime: string } | { ok: false, error: string }}
 */
export function checkImage(bytes, kind) {
  const rule = LIMITS[kind];
  if (!rule) return { ok: false, error: 'Unknown image type' };
  const allowed = rule.types.map((t) => label[t]).join(', ');
  if (!bytes?.length) return { ok: false, error: 'Choose an image first' };
  if (bytes.length > rule.max) return { ok: false, error: `This image is ${kb(bytes.length)}. Use one under ${kb(rule.max)}.` };
  const mime = sniffImage(bytes);
  if (!mime || !rule.types.includes(mime)) return { ok: false, error: `Use a ${allowed} ${kind === 'document' ? 'file' : 'image'}.` };
  return { ok: true, mime };
}
