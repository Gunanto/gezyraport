import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  inisialNama,
  keputusanFotoPusat,
  normalisasiPicture,
  tipeFotoDariBytes,
  urlFotoHeader,
} from "../lib/foto-pusat";
import { parseUserinfo } from "../lib/sso";

const BASE = "https://sso.pakgun.web.id";

describe("foto pengguna pusat (1.2.4)", () => {
  test("picture absolut https diterima; path relatif terhadap GezyLogin", () => {
    expect(normalisasiPicture("https://sso.pakgun.web.id/foto/1.webp", BASE)).toEqual({
      adaKlaim: true,
      url: "https://sso.pakgun.web.id/foto/1.webp",
    });
    expect(normalisasiPicture("/api/directory/users/7/photo", BASE).url).toBe(
      "https://sso.pakgun.web.id/api/directory/users/7/photo"
    );
  });

  test("klaim absen dibedakan dari klaim kosong; skema berbahaya ditolak", () => {
    expect(normalisasiPicture(undefined, BASE)).toEqual({ adaKlaim: false, url: null });
    expect(normalisasiPicture(null, BASE)).toEqual({ adaKlaim: true, url: null });
    expect(normalisasiPicture("", BASE)).toEqual({ adaKlaim: true, url: null });
    expect(normalisasiPicture("javascript:alert(1)", BASE).url).toBeNull();
    expect(normalisasiPicture("data:image/png;base64,AAAA", BASE).url).toBeNull();
    expect(normalisasiPicture("https://user:pass@contoh.id/f.webp", BASE).url).toBeNull();
    expect(normalisasiPicture("bukan url", BASE).url).toBeNull();
  });

  test("parseUserinfo meneruskan picture ternormalisasi", () => {
    const u = parseUserinfo(
      { sub: 7, username: "gunanto", name: "Gunanto", roles: ["guru"], picture: "/foto/7.webp" },
      BASE
    );
    expect(u?.picture).toBe("https://sso.pakgun.web.id/foto/7.webp");
    expect(u?.adaKlaimPicture).toBe(true);
    const lama = parseUserinfo({ sub: 7, username: "gunanto", roles: [] }, BASE);
    expect(lama?.picture).toBeNull();
    expect(lama?.adaKlaimPicture).toBe(false);
  });

  test("keputusan: ambil hanya bila ada foto pusat dan berubah/belum punya", () => {
    const dasar = { punyaSalinan: false, tersimpanUpdatedAt: null };
    expect(keputusanFotoPusat({ ...dasar, hasPhoto: true, photoUpdatedAt: "2026-12-23T00:00:00.000Z" })).toBe("ambil");
    expect(
      keputusanFotoPusat({
        hasPhoto: true,
        photoUpdatedAt: "2026-12-23T00:00:00.000Z",
        punyaSalinan: true,
        tersimpanUpdatedAt: "2026-12-23T00:00:00.000Z",
      })
    ).toBe("tetap");
    expect(
      keputusanFotoPusat({
        hasPhoto: true,
        photoUpdatedAt: "2026-12-24T00:00:00.000Z",
        punyaSalinan: true,
        tersimpanUpdatedAt: "2026-12-23T00:00:00.000Z",
      })
    ).toBe("ambil");
  });

  test("foto lokal lama tidak ditimpa sebelum pengguna mengatur foto di pusat", () => {
    // Belum pernah sinkron foto (tersimpanUpdatedAt kosong) dan
    // pusat belum punya foto: salinan/foto lokal dibiarkan utuh.
    expect(
      keputusanFotoPusat({
        hasPhoto: false,
        photoUpdatedAt: null,
        punyaSalinan: true,
        tersimpanUpdatedAt: null,
      })
    ).toBe("tetap");
    // Field absen (pusat lama): tidak menyentuh apa pun.
    expect(
      keputusanFotoPusat({
        hasPhoto: undefined,
        photoUpdatedAt: undefined,
        punyaSalinan: true,
        tersimpanUpdatedAt: "2026-12-23T00:00:00.000Z",
      })
    ).toBe("tetap");
    // Dihapus di pusat sesudah pernah tersinkron: diteruskan.
    expect(
      keputusanFotoPusat({
        hasPhoto: false,
        photoUpdatedAt: "2026-12-24T00:00:00.000Z",
        punyaSalinan: true,
        tersimpanUpdatedAt: "2026-12-23T00:00:00.000Z",
      })
    ).toBe("hapus");
  });

  test("tipe foto dari magic bytes; berkas lain ditolak", () => {
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    expect(tipeFotoDariBytes(webp)).toBe("image/webp");
    expect(tipeFotoDariBytes(new Uint8Array([0xff, 0xd8, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe("image/jpeg");
    expect(tipeFotoDariBytes(new TextEncoder().encode("<html>galat</html>"))).toBeNull();
    expect(tipeFotoDariBytes(new Uint8Array(4))).toBeNull();
  });

  test("inisial tanpa gelar; header hanya salinan lokal (picture bukan img publik)", () => {
    expect(inisialNama("Gunanto, S.Pd.")).toBe("G");
    expect(inisialNama("Dr. Hj. Siti Aminah, M.Pd.")).toBe("SA");
    expect(inisialNama("")).toBe("?");
    expect(
      urlFotoHeader({ punyaSalinan: true, salinanUpdatedAt: "2026-12-23" })
    ).toEqual({ foto_url: "/api/me/foto?v=2026-12-23", foto_cadangan_url: null });
    expect(urlFotoHeader({ punyaSalinan: false, salinanUpdatedAt: null })).toEqual({
      foto_url: null,
      foto_cadangan_url: null,
    });
  });

  test("header: bulatan foto/inisial + menu akun di common.js dan CSS", () => {
    const js = readFileSync(new URL("../public/js/common.js", import.meta.url), "utf8");
    const css = readFileSync(new URL("../public/css/style.css", import.meta.url), "utf8");
    expect(js).toContain("pasangMenuAkun");
    expect(js).toContain("foto_url");
    expect(js).toContain("menu-akun-panel");
    expect(css).toContain(".avatar-akun");
    expect(css).toContain("border-radius: 50%");
    expect(css).toContain(".menu-akun-panel[hidden]");
  });

  test("kolom foto pusat aditif di db.ts (migrasi non-destruktif)", () => {
    const db = readFileSync(new URL("../db.ts", import.meta.url), "utf8");
    expect(db).toContain('tambahKolom("users", "central_picture_url", "TEXT")');
    expect(db).toContain('tambahKolom("users", "foto_pusat", "BLOB")');
    expect(db).toContain('tambahKolom("users", "foto_pusat_updated_at", "TEXT")');
  });
});
