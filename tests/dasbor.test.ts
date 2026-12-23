// Dasbor 1.2.1 (pola GezyAsko 0.2.1): 6 kartu warna-warni teks
// tengah + hitungan hanya aktif periode berjalan, diuji dengan
// baris lama/nonaktif sungguhan di DB sementara.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dirUji = mkdtempSync(join(tmpdir(), "gezyraport-dasbor-"));
process.env.GEZYRAPORT_DB_PATH = join(dirUji, "utama.db");

const { bukaDb } = await import("../db");
const { hitungStatistikDasbor } = await import("../lib/dasbor");

describe("hitungan dasbor aktif periode berjalan", () => {
  test("baris nonaktif dan periode lama tidak ikut terhitung", () => {
    const db = bukaDb(join(dirUji, "dasbor.db"));
    db.query(
      "INSERT INTO desain_raport (id, semester_aktif, tahun_ajaran_aktif) VALUES (1, 'Genap', '2026/2027')"
    ).run();
    // guru: 2 aktif, 1 nonaktif lokal, 1 nonaktif pusat
    db.exec(`INSERT INTO guru (nama, aktif, central_status) VALUES
      ('Guru A', 1, 'aktif'), ('Guru B', 1, NULL),
      ('Guru Keluar', 0, 'aktif'), ('Guru Nonaktif Pusat', 1, 'nonaktif')`);
    // siswa: 3 aktif, 1 nonaktif, 1 nonaktif pusat
    db.exec(`INSERT INTO siswa (nis, nama, aktif, central_status) VALUES
      ('1', 'Siswa A', 1, 'aktif'), ('2', 'Siswa B', 1, NULL),
      ('3', 'Siswa C', 1, 'aktif'), ('4', 'Siswa Keluar', 0, 'aktif'),
      ('5', 'Siswa Nonaktif Pusat', 1, 'nonaktif')`);
    // kelas: periode aktif, lokal tanpa periode (mandiri lama),
    // periode lama, semester lama, dan nonaktif
    db.exec(`INSERT INTO kelas (nama, tahun_ajaran, semester, aktif) VALUES
      ('7.1', '2026/2027', 'Genap', 1),
      ('7.2', NULL, NULL, 1),
      ('9.1', '2025/2026', 'Genap', 1),
      ('8.1', '2026/2027', 'Ganjil', 1),
      ('7.3', '2026/2027', 'Genap', 0)`);
    db.exec(`INSERT INTO mapel (nama, kode, aktif) VALUES
      ('Matematika', 'MTK', 1), ('Mapel Lama', 'LAMA', 0)`);
    // nilai: 2 terisi periode aktif, 1 kosong periode aktif,
    // 1 terisi periode lama
    db.exec(`INSERT INTO nilai (siswa_id, mapel_id, tahun_ajaran, semester, nilai_angka) VALUES
      (1, 1, '2026/2027', 'Genap', 90),
      (2, 1, '2026/2027', 'Genap', 80),
      (3, 1, '2026/2027', 'Genap', NULL),
      (1, 1, '2026/2027', 'Ganjil', 70)`);
    db.exec(`INSERT INTO catatan_raport (siswa_id, tahun_ajaran, semester, catatan_wali) VALUES
      (1, '2026/2027', 'Genap', 'Baik'),
      (1, '2025/2026', 'Genap', 'Lama')`);

    const s = hitungStatistikDasbor(db as any);
    expect(s).toEqual({
      guru: 2,
      siswa: 3,
      kelas: 2,
      mapel: 1,
      nilai: 2,
      catatan: 1,
      periode: { semester: "Genap", tahun_ajaran: "2026/2027" },
    });
    db.close();
  });
});

describe("kartu dasbor warna-warni teks tengah", () => {
  const root = join(import.meta.dir, "..");
  const css = readFileSync(join(root, "public/css/style.css"), "utf8");
  const index = readFileSync(join(root, "public/index.html"), "utf8");

  test("6 kartu berlabel aktif/periode + label periode aktif", () => {
    for (const label of [
      "Guru aktif",
      "Siswa aktif",
      "Kelas aktif",
      "Mapel aktif",
      "Nilai terisi periode ini",
      "Catatan raport periode ini",
      "Periode aktif: Semester",
      "hanya yang aktif pada periode ini",
    ])
      expect(index).toContain(label);
    expect(index).toContain("/css/style.css?v=20261223c");
  });

  test("gradasi 6 warna Asko, teks tengah putih, HP 2 kolom", () => {
    for (const warna of ["#2563eb", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2"])
      expect(css).toContain(warna);
    expect(css).toContain(".stat-card:nth-child(6n+6)");
    expect(css).toContain("text-align:center;color:#fff");
    expect(css).toContain(".stat-grid{grid-template-columns:repeat(2,1fr)}");
  });
});
