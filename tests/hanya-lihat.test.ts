// Hanya-lihat 1.2.2 (keputusan Pak Gun 23 Des 2026): pengawas/
// kepsek MURNI masuk sebagai guru hanya-lihat — cakupan lihat
// semua kelas (leger/raport/catatan), mutasi ditolak middleware
// global server, logout tetap boleh. Guru merangkap pengawas/
// kepsek tetap penuh. Flag diturunkan dari users.central_roles
// (tanpa migrasi), diperbarui login SSO + sinkronisasi.
// Semua DB sementara; data/raport.db tidak disentuh.
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dirUji = mkdtempSync(join(tmpdir(), "gezyraport-hl-"));
process.env.GEZYRAPORT_DB_PATH = join(dirUji, "utama.db");

const { bukaDb } = await import("../db");
const {
  decideSsoLink, hanyaLihatDariCentralRoles, hanyaLihatDariRoles,
  peranJit, peranLokalDariRoles,
} = await import("../lib/sso");
const { applySnapshot, selaraskanPenggunaTertaut } =
  await import("../lib/gezylogin");

const root = join(import.meta.dir, "..");
const common = readFileSync(join(root, "public", "js", "common.js"), "utf8");

function dbBaru(nama: string) {
  const db = bukaDb(join(dirUji, nama));
  db.query("INSERT INTO desain_raport (id, nama_sekolah, semester_aktif, tahun_ajaran_aktif) VALUES (1, 'SMP Lokal', 'Ganjil', '2026/2027')").run();
  return db;
}

describe("pemetaan pengawas/kepsek hanya-lihat", () => {
  test("pengawas murni -> guru JIT, tidak lagi ditolak", () => {
    expect(peranLokalDariRoles(["pengawas"])).toBe("guru");
    expect(peranJit(["pengawas"])).toBe("guru");
    expect(peranLokalDariRoles(["kepala_sekolah"])).toBe("guru");
    expect(peranJit(["kepala_sekolah"])).toBe("guru");
    expect(decideSsoLink({
      sub: "901", roles: ["pengawas"], linkedUser: null, usernameUser: null,
    })).toEqual({ jenis: "jit", peran: "guru" });
  });

  test("hanya-lihat hanya yang murni; merangkap tetap penuh", () => {
    expect(hanyaLihatDariRoles(["pengawas"])).toBe(true);
    expect(hanyaLihatDariRoles(["kepala_sekolah"])).toBe(true);
    expect(hanyaLihatDariRoles(["pengawas", "kepala_sekolah"])).toBe(true);
    expect(hanyaLihatDariRoles(["guru", "pengawas"])).toBe(false);
    expect(hanyaLihatDariRoles(["guru", "kepala_sekolah"])).toBe(false);
    expect(hanyaLihatDariRoles(["app_admin", "pengawas"])).toBe(false);
    expect(hanyaLihatDariRoles(["admin", "kepala_sekolah"])).toBe(false);
    expect(hanyaLihatDariRoles(["guru"])).toBe(false);
    expect(hanyaLihatDariRoles(["tu"])).toBe(false);
    expect(hanyaLihatDariCentralRoles('["pengawas"]')).toBe(true);
    expect(hanyaLihatDariCentralRoles(null)).toBe(false);
    expect(hanyaLihatDariCentralRoles("rusak")).toBe(false);
  });

  test("kepsek yang dulu guru penuh turun hanya-lihat; peran guru kembali = penuh lagi", () => {
    const db = dbBaru("selaras.db");
    db.query("INSERT INTO users (id, username, password_hash, role, central_user_id, central_status, central_roles) VALUES (1, 'kepsek1', 'x', 'guru', 902, 'aktif', '[\"guru\",\"kepala_sekolah\"]')").run();
    // Pusat kini hanya kepala_sekolah: peran lokal tetap guru,
    // central_roles diperbarui -> flag hanya-lihat menyala.
    selaraskanPenggunaTertaut(db, 1, ["kepala_sekolah"]);
    let u = db.query("SELECT role, central_roles FROM users WHERE id = 1").get() as any;
    expect(u.role).toBe("guru");
    expect(hanyaLihatDariCentralRoles(u.central_roles)).toBe(true);
    // Merangkap guru lagi: flag padam.
    selaraskanPenggunaTertaut(db, 1, ["guru", "kepala_sekolah"]);
    u = db.query("SELECT role, central_roles FROM users WHERE id = 1").get() as any;
    expect(hanyaLihatDariCentralRoles(u.central_roles)).toBe(false);
    db.close();
  });

  test("sinkronisasi menarik pengawas dari /staff sebagai guru hanya-lihat", () => {
    const db = dbBaru("sync.db");
    const hasil = applySnapshot(db, {
      period: { id: 10, academic_year: "2026/2027", semester: "Genap", school: "SMP Contoh" },
      classes: [], subjects: new Map(),
      staff: [
        { sub: "901", name: "Pak Pengawas", username: "pengawas901", nip: null, roles: ["pengawas"], status: "aktif" },
        { sub: "902", name: "Bu Kepsek", username: "kepsek902", nip: null, roles: ["kepala_sekolah"], status: "aktif" },
        { sub: "903", name: "Staf TU", username: "tu903", nip: null, roles: ["tu"], status: "aktif" },
      ],
      assignments: [], students: [], events: [], lastEventId: 0,
      version: 5, school: null, staffFetchOk: true, fetchErrors: [], catatan: [],
    } as any, { simulasi: false, hashBaru: "x" });
    expect(hasil.barisGagal).toEqual([]);
    for (const username of ["pengawas901", "kepsek902"]) {
      const u = db.query("SELECT role, central_roles FROM users WHERE username = ?").get(username) as any;
      expect(u.role).toBe("guru");
      expect(hanyaLihatDariCentralRoles(u.central_roles)).toBe(true);
      const g = db.query("SELECT nama FROM guru WHERE user_id = (SELECT id FROM users WHERE username = ?)").get(username) as any;
      expect(g).not.toBeNull();
    }
    expect(db.query("SELECT id FROM users WHERE username = 'tu903'").get()).toBeNull();
    expect(hasil.catatan.join(" ")).toContain("1 staf pusat tanpa peran guru/pengawas/kepsek/app_admin");
    db.close();
  });

  test("frontend: label Hanya lihat + menu baca + tombol aksi disembunyikan", () => {
    expect(common).toContain('"Hanya lihat"');
    expect(common).toContain("user.hanya_lihat");
    expect(common).toContain("terapkanHanyaLihat");
    expect(common).toContain('"btnSimpan", "btnImport"');
  });
});

// ---------- Server HTTP ----------
const port = 19000 + Math.floor(Math.random() * 2000);
let proc: ReturnType<typeof Bun.spawn>;

async function tungguServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/footer`);
      if (r.ok) return;
    } catch { /* belum siap */ }
    await Bun.sleep(200);
  }
  throw new Error("server uji tidak kunjung siap");
}

async function login(username: string) {
  const r = await fetch(`http://127.0.0.1:${port}/api/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password: "guru123" }),
  });
  return { status: r.status, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}

describe("server: hanya-lihat lihat semua, mutasi ditolak", () => {
  beforeAll(async () => {
    const jalurDb = join(dirUji, "server.db");
    const db = dbBaru("server.db");
    const hash = await Bun.password.hash("guru123");
    // Pengawas murni + kepsek murni + guru merangkap pengawas (wali 7.1).
    db.query("INSERT INTO users (id, username, password_hash, role, central_user_id, central_status, central_roles) VALUES (1, 'pengawas1', ?, 'guru', 901, 'aktif', '[\"pengawas\"]')").run(hash);
    db.query("INSERT INTO users (id, username, password_hash, role, central_user_id, central_status, central_roles) VALUES (2, 'kepsek1', ?, 'guru', 902, 'aktif', '[\"kepala_sekolah\"]')").run(hash);
    db.query("INSERT INTO users (id, username, password_hash, role, central_user_id, central_status, central_roles) VALUES (3, 'merangkap1', ?, 'guru', 903, 'aktif', '[\"guru\",\"pengawas\"]')").run(hash);
    db.query("INSERT INTO guru (id, user_id, nama) VALUES (1, 1, 'Pak Pengawas'), (2, 2, 'Bu Kepsek'), (3, 3, 'Guru Merangkap')").run();
    db.query("INSERT INTO kelas (id, nama, tingkat, wali_guru_id) VALUES (1, '7.1', '7', 3), (2, '8.2', '8', NULL)").run();
    db.query("INSERT INTO mapel (id, nama, kode, urutan, aktif) VALUES (1, 'Matematika', 'MTK', 1, 1)").run();
    db.query("INSERT INTO guru_mapel (guru_id, mapel_id, kelas_id) VALUES (3, 1, 1)").run();
    db.query("INSERT INTO siswa (id, nis, nama, kelas_id) VALUES (1, '111', 'Ahmad', 1), (2, '222', 'Bella', 2)").run();
    db.query("INSERT INTO nilai (siswa_id, mapel_id, tahun_ajaran, semester, nilai_angka) VALUES (2, 1, '2026/2027', 'Ganjil', 90)").run();
    db.close();
    proc = Bun.spawn(["bun", "server.ts"], {
      cwd: root,
      env: {
        ...process.env, PORT: String(port), GEZYRAPORT_DB_PATH: jalurDb,
        GEZYLOGIN_BASE_URL: "", GEZYLOGIN_CLIENT_SECRET: "",
      },
      stdout: "ignore", stderr: "ignore",
    });
    await tungguServer();
  });
  afterAll(() => proc.kill());

  test("pengawas: /api/me hanya_lihat, leger+raport+catatan semua kelas", async () => {
    const s = await login("pengawas1");
    expect(s.status).toBe(200);
    const me = await (await fetch(`http://127.0.0.1:${port}/api/me`, { headers: { Cookie: s.cookie } })).json();
    expect(me.user.role).toBe("guru");
    expect(me.user.hanya_lihat).toBe(true);

    const kelas = await (await fetch(`http://127.0.0.1:${port}/api/leger/kelas`, { headers: { Cookie: s.cookie } })).json();
    expect(kelas.kelas.map((k: any) => k.nama)).toEqual(["7.1", "8.2"]);
    const leger = await fetch(`http://127.0.0.1:${port}/api/leger?kelas_id=2`, { headers: { Cookie: s.cookie } });
    expect(leger.status).toBe(200);

    // Raport siswa kelas yang bukan binaannya + raport sekelas.
    const raport = await fetch(`http://127.0.0.1:${port}/api/raport?siswa_id=2`, { headers: { Cookie: s.cookie } });
    expect(raport.status).toBe(200);
    expect((await raport.json()).identitas.nama).toBe("Bella");
    const sekelas = await fetch(`http://127.0.0.1:${port}/api/raport/kelas/2`, { headers: { Cookie: s.cookie } });
    expect(sekelas.status).toBe(200);

    const wali = await fetch(`http://127.0.0.1:${port}/api/catatan/wali?kelas_id=2`, { headers: { Cookie: s.cookie } });
    expect(wali.status).toBe(200);
    const bk = await fetch(`http://127.0.0.1:${port}/api/catatan/bk?kelas_id=2`, { headers: { Cookie: s.cookie } });
    expect(bk.status).toBe(200);
  });

  test("pengawas + kepsek: semua mutasi 403 bahasa manusia, logout boleh", async () => {
    for (const username of ["pengawas1", "kepsek1"]) {
      const s = await login(username);
      const mutasi: Array<[string, string, any]> = [
        ["PUT", "/api/guru/nilai", { kelas_id: 2, mapel_id: 1, nilai: [{ siswa_id: 2, nilai_angka: 50 }] }],
        ["PUT", "/api/guru/rentang", { mapel_id: 1, rentang: [{ label: "A", min_nilai: 90, max_nilai: 100 }] }],
        ["PUT", "/api/catatan/wali", { kelas_id: 2, rows: [{ siswa_id: 2, catatan_wali: "x", sakit: 0, izin: 0, alpa: 0 }] }],
        ["PUT", "/api/catatan/bk", { kelas_id: 2, rows: [{ siswa_id: 2, catatan_bk: "x" }] }],
        ["POST", "/api/admin/kelas", { nama: "9.9", tingkat: "9" }],
        ["DELETE", "/api/admin/kelas/2", undefined],
      ];
      for (const [method, path, body] of mutasi) {
        const r = await fetch(`http://127.0.0.1:${port}${path}`, {
          method,
          headers: { "Content-Type": "application/json", Cookie: s.cookie },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        expect(r.status, `${username} ${method} ${path}`).toBe(403);
        expect((await r.json()).error).toContain("hanya lihat");
      }
      const keluar = await fetch(`http://127.0.0.1:${port}/api/logout`, {
        method: "POST", headers: { Cookie: s.cookie },
      });
      expect(keluar.status).toBe(200);
    }
    // Nilai Bella tidak berubah oleh percobaan mutasi di atas.
    const s = await login("pengawas1");
    const raport = await (await fetch(`http://127.0.0.1:${port}/api/raport?siswa_id=2`, { headers: { Cookie: s.cookie } })).json();
    expect(raport.rows[0].nilai).toBe(90);
  });

  test("guru merangkap pengawas tetap penuh: mutasi wali/nilai jalan", async () => {
    const s = await login("merangkap1");
    const me = await (await fetch(`http://127.0.0.1:${port}/api/me`, { headers: { Cookie: s.cookie } })).json();
    expect(me.user.hanya_lihat).toBe(false);
    const wali = await fetch(`http://127.0.0.1:${port}/api/catatan/wali`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: s.cookie },
      body: JSON.stringify({ kelas_id: 1, rows: [{ siswa_id: 1, catatan_wali: "Baik", sakit: 1, izin: 0, alpa: 0 }] }),
    });
    expect(wali.status).toBe(200);
    const nilai = await fetch(`http://127.0.0.1:${port}/api/guru/nilai`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: s.cookie },
      body: JSON.stringify({ kelas_id: 1, mapel_id: 1, nilai: [{ siswa_id: 1, nilai_angka: 88 }] }),
    });
    expect(nilai.status).toBe(200);
    // Cakupan lihat merangkap tetap binaan sendiri, bukan semua kelas.
    const leger = await fetch(`http://127.0.0.1:${port}/api/leger?kelas_id=2`, { headers: { Cookie: s.cookie } });
    expect(leger.status).toBe(403);
  });
});
