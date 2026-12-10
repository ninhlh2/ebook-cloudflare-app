import { unzipSync } from 'fflate';

export function hasZipSignature(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (
    (bytes[2] === 0x03 && bytes[3] === 0x04) ||
    (bytes[2] === 0x05 && bytes[3] === 0x06) ||
    (bytes[2] === 0x07 && bytes[3] === 0x08)
  );
}

export async function extractEpubCover(bytes: ArrayBuffer): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  try {
    const files = unzipSync(new Uint8Array(bytes));
    const decoder = new TextDecoder();
    const container = files['META-INF/container.xml'];
    if (!container) return null;
    const containerXml = decoder.decode(container);
    const rootfile = containerXml.match(/<rootfile[^>]*full-path="([^"]+)"/i)?.[1];
    if (!rootfile) return null;
    const opf = files[rootfile];
    if (!opf) return null;
    const opfXml = decoder.decode(opf);
    const opfDir = rootfile.includes('/') ? rootfile.slice(0, rootfile.lastIndexOf('/') + 1) : '';

    let coverHref = opfXml.match(/<meta[^>]*name="cover"[^>]*content="([^"]+)"/i)?.[1]
      ? opfXml.match(/<item[^>]*id="([^"]+)"[^>]*href="([^"]+)"[^>]*properties="cover-image"/i)?.[2] ?? null
      : null;

    if (!coverHref) {
      const coverId = opfXml.match(/<meta[^>]*name="cover"[^>]*content="([^"]+)"/i)?.[1];
      if (coverId) {
        const escaped = coverId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        coverHref = opfXml.match(new RegExp(`<item[^>]*id="${escaped}"[^>]*href="([^"]+)"`, 'i'))?.[1] ?? null;
      }
    }

    if (!coverHref) {
      coverHref = opfXml.match(/<item[^>]*properties="cover-image"[^>]*href="([^"]+)"/i)?.[1]
        ?? opfXml.match(/<item[^>]*href="([^"]+)"[^>]*(?:media-type="image\/(?:jpeg|png|webp)")/i)?.[1]
        ?? null;
    }

    if (!coverHref) return null;
    const coverPath = new URL(encodeURI(coverHref), `https://epub.local/${opfDir}`).pathname.slice(1);
    let cover = files[coverPath] ?? files[decodeURI(coverPath)] ?? files[`${opfDir}${coverHref}`];
    if (!cover) {
      const normalized = Object.keys(files).find((key) => key.endsWith(`/${coverHref}`) || key === coverHref);
      if (normalized) cover = files[normalized];
    }
    if (!cover) return null;
    const ext = coverHref.toLowerCase();
    const contentType = ext.endsWith('.png') ? 'image/png' : ext.endsWith('.webp') ? 'image/webp' : ext.endsWith('.gif') ? 'image/gif' : 'image/jpeg';
    return { bytes: cover, contentType };
  } catch {
    return null;
  }
}

export async function extractEpubMetadata(bytes: ArrayBuffer): Promise<{ title?: string; authors?: string; description?: string; language?: string; publisher?: string; identifier?: string }> {
  try {
    const files = unzipSync(new Uint8Array(bytes));
    const container = files['META-INF/container.xml'];
    if (!container) return {};
    const containerXml = new TextDecoder().decode(container);
    const rootfile = containerXml.match(/<rootfile[^>]*full-path="([^"]+)"/i)?.[1];
    if (!rootfile || !files[rootfile]) return {};
    const opfXml = new TextDecoder().decode(files[rootfile]);
    const normalizeText = (value: string) => {
      let text = value.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/&#([0-9]+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10))).trim();
      if (/[ÃÄÅÂ]/.test(text)) {
        try { text = decodeURIComponent(escape(text)); } catch {}
      }
      return text;
    };
    const tag = (name: string) => normalizeText(opfXml.match(new RegExp(`<${name}[^>]*>(.*?)</${name}>`, 'is'))?.[1] || '');
    const description = tag('dc:description') || tag('description');
    return {
      title: tag('dc:title') || tag('title'),
      authors: tag('dc:creator') || tag('creator'),
      description,
      language: tag('dc:language') || tag('language'),
      publisher: tag('dc:publisher') || tag('publisher'),
      identifier: tag('dc:identifier') || tag('identifier'),
    };
  } catch { return {}; }
}

export async function validateEpub(file: File): Promise<string | null> {
  if (file.size > 50 * 1024 * 1024) return 'EPUB exceeds 50 MB';
  if (!file.name.toLowerCase().endsWith('.epub')) return 'Only EPUB files are supported';
  const bytes = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (!hasZipSignature(bytes)) return 'Invalid EPUB/ZIP container';
  return null;
}
