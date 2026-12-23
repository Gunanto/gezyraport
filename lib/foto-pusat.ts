// GezyRaport 1.2.4 — foto pengguna pusat (GezyLogin) di header.
//
// Kontrak pusat yang SUDAH ada (GezyLogin 1.45.0): Directory
// mengirim has_photo + photo_updated_at pada daftar staf/murid dan
// berkas WebP (maks 480x480, maks 200 KB) diambil dari
// GET /api/directory/users/:sub/photo dengan token klien
// confidential directory:read. Sinkronisasi menyimpan SALINAN
// lokal di users.foto_pusat supaya header tetap berfoto saat pusat
// tak terjangkau / login lokal / mode mandiri sesudah pernah sync.
//
// Klaim `picture` token SSO/userinfo (GezyLogin 1.51.0, kontrak
// docs/integrasi-klien.md §7i): URL absolut Directory
// /api/directory/users/:sub/photo?v=<epoch>, null bila belum
// berfoto, disertai picture_updated_at (ISO; berubah juga saat
// foto dihapus, null bila belum pernah). PENTING: picture BUKAN
// tautan gambar publik — jangan dipasang sebagai <img src>
// (401/403, foto murid tidak boleh terbuka publik). Klien
// menyalin berkasnya server-ke-server saat sinkronisasi/login
// (token directory:read atau token pengguna sendiri) dan
// menyajikan salinan lokalnya; header hanya memakai salinan itu,
// inisial nama bila salinan belum ada.
//
// Foto lokal lama TIDAK ditimpa diam-diam: selama pusat menyatakan
// has_photo=false dan salinan lokal belum pernah berasal dari
// pusat, sinkronisasi tidak menyentuh foto lokal. Penghapusan di
// pusat hanya diteruskan bila salinan yang ada memang hasil
// sinkronisasi sebelumnya (photo_updated_at berubah sesudahnya).

/** Hasil baca klaim picture: bedakan "klaim tidak ada" (pusat lama)
 * dari "klaim ada tetapi kosong" (belum mengatur foto). */
export interface KlaimPicture {
  adaKlaim: boolean;
  url: string | null;
}

/**
 * Normalisasi klaim picture menjadi URL http(s) yang aman dimuat
 * sebagai <img>. Relatif terhadap baseUrl GezyLogin hanya untuk
 * path absolut; skema lain (data:, javascript:, blob:) dan URL
 * ber-kredensial ditolak (null) supaya klaim rusak tidak menjadi
 * lubang XSS/SSRF tampilan.
 */
export function normalisasiPicture(
  picture: unknown,
  baseUrl: string
): KlaimPicture {
  if (picture === undefined) return { adaKlaim: false, url: null };
  if (typeof picture !== "string" || !picture.trim())
    return { adaKlaim: true, url: null };
  const mentah = picture.trim();
  try {
    const url = mentah.startsWith("/")
      ? new URL(mentah, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`)
      : new URL(mentah);
    if (url.protocol !== "https:" && url.protocol !== "http:")
      return { adaKlaim: true, url: null };
    if (url.username || url.password) return { adaKlaim: true, url: null };
    return { adaKlaim: true, url: url.toString() };
  } catch {
    return { adaKlaim: true, url: null };
  }
}

export type KeputusanFotoPusat = "ambil" | "hapus" | "tetap";

/**
 * Keputusan sinkronisasi satu pengguna:
 * - has_photo tidak diketahui (field absen, pusat lama): tetap.
 * - has_photo=true: ambil bila belum punya salinan atau
 *   photo_updated_at berbeda dari yang tersimpan.
 * - has_photo=false: hapus HANYA bila salinan yang ada berasal
 *   dari sinkronisasi sebelumnya (tersimpanUpdatedAt terisi) dan
 *   photo_updated_at pusat berubah sesudahnya (= dihapus di
 *   pusat). Selain itu tetap — foto lokal lama utuh selama
 *   pengguna belum mengatur foto di pusat.
 */
export function keputusanFotoPusat(input: {
  hasPhoto: boolean | undefined;
  photoUpdatedAt: string | null | undefined;
  punyaSalinan: boolean;
  tersimpanUpdatedAt: string | null | undefined;
}): KeputusanFotoPusat {
  const pusat = input.photoUpdatedAt ?? null;
  const tersimpan = input.tersimpanUpdatedAt ?? null;
  if (input.hasPhoto === undefined) return "tetap";
  if (input.hasPhoto) {
    if (!input.punyaSalinan) return "ambil";
    if (pusat && pusat !== tersimpan) return "ambil";
    return "tetap";
  }
  if (input.punyaSalinan && tersimpan && pusat && pusat !== tersimpan)
    return "hapus";
  return "tetap";
}

/** Batas salinan lokal: pusat maks 200 KB; beri ruang 512 KB. */
export const FOTO_PUSAT_MAKS_BYTES = 512 * 1024;

/**
 * Kenali tipe gambar dari magic bytes (bukan dari header pusat
 * semata). Mengembalikan content-type atau null bila bukan
 * WebP/JPEG/PNG yang dikenal.
 */
export function tipeFotoDariBytes(bytes: Uint8Array): string | null {
  if (bytes.byteLength < 12) return null;
  const ascii = (mulai: number, panjang: number) =>
    String.fromCharCode(...bytes.slice(mulai, mulai + panjang));
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return "image/webp";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (
    bytes[0] === 0x89 &&
    ascii(1, 3) === "PNG" &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a
  )
    return "image/png";
  return null;
}

const GELAR_DEPAN = new Set([
  "dr", "drs", "dra", "h", "hj", "ir", "prof", "ust", "ustadz", "ustadzah",
]);

/**
 * Inisial bulatan header dari nama tampil: dua huruf pertama kata
 * bermakna (gelar depan dan gelar sesudah koma dilewati), huruf
 * besar. Nama kosong -> "?".
 */
export function inisialNama(nama: string | null | undefined): string {
  const bersih = String(nama ?? "")
    .split(",")[0]
    .replace(/[.'’]/g, " ")
    .trim();
  const kata = bersih
    .split(/\s+/)
    .filter((k) => k && !GELAR_DEPAN.has(k.toLowerCase()));
  if (!kata.length) return "?";
  return kata
    .slice(0, 2)
    .map((k) => [...k][0].toUpperCase())
    .join("");
}

/**
 * URL foto untuk header: HANYA salinan lokal (picture pusat bukan
 * tautan publik, kontrak §7i). Salinan kosong berarti inisial.
 */
export function urlFotoHeader(input: {
  punyaSalinan: boolean;
  salinanUpdatedAt: string | null | undefined;
  jalurSalinan?: string;
}): { foto_url: string | null; foto_cadangan_url: string | null } {
  const jalur = input.jalurSalinan ?? "/api/me/foto";
  return {
    foto_url: input.punyaSalinan
      ? `${jalur}?v=${encodeURIComponent(input.salinanUpdatedAt ?? "1")}`
      : null,
    foto_cadangan_url: null,
  };
}
