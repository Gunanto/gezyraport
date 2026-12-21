// Regresi 1.1.3: orang pusat berstatus nonaktif yang belum ada
// lokal dilewati sinkronisasi (tidak ditambah), yang sudah ada
// lokal ditandai nonaktif. Kejadian live 21 Des 2026: Simulasi
// sinkronisasi pertama menampilkan 4 murid yang sudah keluar
// sekolah dan dinonaktifkan di GezyLogin sebagai "Murid baru".
// Pola sama diperiksa untuk guru dan orang tua.

import { describe, test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dirUji = mkdtempSync(join(tmpdir(), "gezyraport-nonaktif-"));
process.env.GEZYRAPORT_DB_PATH = join(dirUji, "utama.db");

const { bukaDb } = await import("../db");
const { applySnapshot } = await import("../lib/gezylogin");

function snapshot() {
  return {
    period: { id: 10, academic_year: "2026/2027", semester: "Ganjil", school: "SMP Contoh" },
    classes: [
      { id: 100, code: "7.1", name: "7.1", level: "7", status: "aktif", wali_sub: null },
    ],
    subjects: new Map(),
    staff: [
      // Guru nonaktif baru: dilewati.
      { sub: "501", name: "Guru Keluar", username: "19750101", nip: "19750101", roles: ["guru"], status: "nonaktif" },
      // Guru aktif baru: ditambah seperti biasa.
      { sub: "502", name: "Guru Aktif", username: "19850202", nip: "19850202", roles: ["guru"], status: "aktif" },
      // Guru nonaktif yang akunnya sudah ada lokal: ditandai.
      { sub: "503", name: "Guru Lama Keluar", username: "19760303", nip: "19760303", roles: ["guru"], status: "nonaktif" },
      // Guru nonaktif, profil lokal ada tanpa akun: profil ditandai.
      { sub: "504", name: "Profil Saja Keluar", username: "19770404", nip: "19770404", roles: ["guru"], status: "nonaktif" },
    ],
    assignments: [],
    students: [
      // Murid nonaktif baru (sudah keluar): dilewati, ortunya yang
      // aktif pun tidak boleh lahir sebagai akun yatim.
      {
        sub: "601", name: "Murid Keluar", username: "111", nis: "111",
        status: "nonaktif", class_id: 100, class_code: "7.1",
        enrolmen_aktif: true, enrollment_id: 1, profil_ok: true,
        parents: [{ sub: "701", name: "Ortu Murid Keluar", username: "ortu701", status: "aktif" }],
      },
      // Murid aktif baru + ortu nonaktif baru (dilewati) + ortu
      // aktif baru (ditambah).
      {
        sub: "602", name: "Murid Aktif", username: "112", nis: "112",
        status: "aktif", class_id: 100, class_code: "7.1",
        enrolmen_aktif: true, enrollment_id: 2, profil_ok: true,
        parents: [
          { sub: "702", name: "Ortu Nonaktif", username: "ortu702", status: "nonaktif" },
          { sub: "703", name: "Ortu Aktif", username: "ortu703", status: "aktif" },
        ],
      },
      // Murid nonaktif yang baris + akunnya sudah ada lokal:
      // ditandai nonaktif, sesi dicabut.
      {
        sub: "603", name: "Murid Lama Keluar", username: "113", nis: "113",
        status: "nonaktif", class_id: 100, class_code: "7.1",
        enrolmen_aktif: true, enrollment_id: 3, profil_ok: true,
        parents: [{ sub: "704", name: "Ortu Lama Nonaktif", username: "ortu704", status: "nonaktif" }],
      },
      // Murid nonaktif, baris siswa ada lokal tetapi akun belum:
      // baris ditandai, akun login tidak dibuatkan.
      {
        sub: "604", name: "Murid Tanpa Akun Keluar", username: "114", nis: "114",
        status: "nonaktif", class_id: 100, class_code: "7.1",
        enrolmen_aktif: true, enrollment_id: 4, profil_ok: true,
        parents: [],
      },
    ],
    events: [],
    lastEventId: 9,
    version: 9,
    school: null,
    staffFetchOk: true,
    fetchErrors: [],
    catatan: [],
  } as any;
}

function dbAwal(nama: string) {
  const db = bukaDb(join(dirUji, nama));
  db.query("INSERT INTO desain_raport (id, nama_sekolah, semester_aktif, tahun_ajaran_aktif) VALUES (1, 'SMP Lokal', 'Ganjil', '2026/2027')").run();
  db.query("INSERT INTO kelas (id, nama, kode, tingkat, aktif, central_class_id) VALUES (1, '7.1', '7.1', '7', 1, 100)").run();
  // Guru lama (akun + profil) tertaut pusat 503.
  db.query("INSERT INTO users (id, username, password_hash, role, aktif, central_user_id, central_status) VALUES (1, '19760303', 'x', 'guru', 1, 503, 'aktif')").run();
  db.query("INSERT INTO guru (id, user_id, nama, nip, aktif, central_user_id, central_status) VALUES (1, 1, 'Guru Lama Keluar', '19760303', 1, 503, 'aktif')").run();
  db.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ('sesi-guru-lama', 1, 9999999999)").run();
  // Profil guru tanpa akun, NIP 19770404.
  db.query("INSERT INTO guru (id, user_id, nama, nip, aktif) VALUES (2, NULL, 'Profil Saja Keluar', '19770404', 1)").run();
  // Murid lama (baris + akun) tertaut pusat 603.
  db.query("INSERT INTO users (id, username, password_hash, role, aktif, central_user_id, central_status) VALUES (2, '113', 'x', 'siswa', 1, 603, 'aktif')").run();
  db.query("INSERT INTO siswa (id, user_id, nis, nama, kelas_id, aktif, central_user_id, central_status) VALUES (1, 2, '113', 'Murid Lama Keluar', 1, 1, 603, 'aktif')").run();
  db.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ('sesi-murid-lama', 2, 9999999999)").run();
  // Ortu lama tertaut pusat 704, tertaut anak 603.
  db.query("INSERT INTO users (id, username, password_hash, role, aktif, central_user_id, central_status) VALUES (3, 'ortu704', 'x', 'siswa', 1, 704, 'aktif')").run();
  db.query("INSERT INTO siswa_links (user_id, siswa_id, jenis) VALUES (3, 1, 'ortu')").run();
  db.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ('sesi-ortu-lama', 3, 9999999999)").run();
  // Baris siswa tanpa akun, NIS 114.
  db.query("INSERT INTO siswa (id, user_id, nis, nama, kelas_id, aktif) VALUES (2, NULL, '114', 'Murid Tanpa Akun Keluar', 1, 1)").run();
  return db;
}

describe("sinkronisasi: orang pusat nonaktif yang belum ada lokal dilewati", () => {
  test("murid/guru/ortu nonaktif baru tidak ditambah; yang sudah ada ditandai nonaktif", () => {
    const db = dbAwal("nonaktif.db");
    const hasil = applySnapshot(db, snapshot(), { simulasi: false, hashBaru: "hash-uji" });

    expect(hasil.barisGagal).toEqual([]);
    // Hanya yang aktif yang ditambah.
    expect(hasil.summary.murid.tambah).toBe(1);
    expect(hasil.summary.guru.tambah).toBe(1);
    expect(hasil.summary.ortu.tambah).toBe(1);
    expect(hasil.detail.murid_baru).toEqual(["Murid Aktif (112)"]);
    expect(hasil.detail.guru_baru).toEqual(["Guru Aktif (19850202)"]);
    expect(hasil.detail.murid_belum_tertaut.map((m) => m.sub)).toEqual(["602"]);
    expect(hasil.detail.guru_belum_tertaut.map((g) => g.sub)).toEqual(["502"]);
    expect(hasil.detail.ortu_belum_tertaut.map((o) => o.sub)).toEqual(["703"]);
    // Catatan menyebut yang dilewati satu-satu.
    const catatan = hasil.catatan.join("\n");
    expect(catatan).toContain("Murid pusat Murid Keluar (111) berstatus nonaktif");
    expect(catatan).toContain("dilewati, tidak ditambah");
    expect(catatan).toContain("Guru pusat Guru Keluar (19750101) berstatus nonaktif");
    expect(catatan).toContain("Orang tua pusat Ortu Nonaktif (ortu702) berstatus nonaktif");

    // Tidak ada baris/akun baru untuk yang nonaktif.
    expect(db.query("SELECT * FROM siswa WHERE nis = '111'").get()).toBeNull();
    expect(db.query("SELECT * FROM users WHERE username IN ('111', '19750101', 'ortu701', 'ortu702')").all()).toEqual([]);
    expect(db.query("SELECT * FROM guru WHERE nip = '19750101'").get()).toBeNull();
    // Yang aktif masuk normal.
    expect(db.query("SELECT * FROM siswa WHERE nis = '112' AND aktif = 1").get()).toBeTruthy();
    expect(db.query("SELECT * FROM users WHERE username = 'ortu703' AND aktif = 1").get()).toBeTruthy();

    // Yang sudah ada lokal ditandai nonaktif + sesi dicabut.
    const guruLama = db.query("SELECT * FROM users WHERE id = 1").get() as any;
    expect(guruLama.aktif).toBe(0);
    expect(guruLama.central_status).toBe("nonaktif");
    expect((db.query("SELECT aktif FROM guru WHERE id = 1").get() as any).aktif).toBe(0);
    const profil = db.query("SELECT * FROM guru WHERE id = 2").get() as any;
    expect(profil.aktif).toBe(0);
    expect(profil.central_user_id).toBe(504);
    const muridLama = db.query("SELECT * FROM siswa WHERE id = 1").get() as any;
    expect(muridLama.aktif).toBe(0);
    expect(muridLama.central_status).toBe("nonaktif");
    expect((db.query("SELECT aktif FROM users WHERE id = 2").get() as any).aktif).toBe(0);
    const ortuLama = db.query("SELECT * FROM users WHERE id = 3").get() as any;
    expect(ortuLama.aktif).toBe(0);
    expect(ortuLama.central_status).toBe("nonaktif");
    expect((db.query("SELECT COUNT(*) c FROM sessions").get() as any).c).toBe(0);
    expect(hasil.summary.murid.nonaktif).toBe(2); // murid lama + tanpa akun
    expect(hasil.summary.guru.nonaktif).toBe(2); // guru lama + profil saja
    expect(hasil.summary.ortu.nonaktif).toBe(1);

    // Baris siswa tanpa akun ditandai, akun login tidak dibuatkan.
    const tanpaAkun = db.query("SELECT * FROM siswa WHERE nis = '114'").get() as any;
    expect(tanpaAkun.aktif).toBe(0);
    expect(tanpaAkun.central_user_id).toBe(604);
    expect(db.query("SELECT * FROM users WHERE username = '114'").get()).toBeNull();
    db.close();
  });

  test("simulasi meramalkan hal yang sama tanpa menulis", () => {
    const db = dbAwal("nonaktif-simulasi.db");
    const hasil = applySnapshot(db, snapshot(), { simulasi: true, hashBaru: "hash-uji" });
    expect(hasil.summary.murid.tambah).toBe(1);
    expect(hasil.detail.murid_baru).toEqual(["Murid Aktif (112)"]);
    expect(hasil.catatan.join("\n")).toContain("Murid Keluar (111)");
    // Rollback: tidak ada yang tertulis.
    expect(db.query("SELECT * FROM siswa WHERE nis = '112'").get()).toBeNull();
    expect((db.query("SELECT aktif FROM siswa WHERE id = 1").get() as any).aktif).toBe(1);
    db.close();
  });
});
