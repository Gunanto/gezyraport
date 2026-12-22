// Statistik dasbor GezyRaport (1.2.1, pola GezyAsko 0.2.1): hanya
// yang aktif pada periode berjalan. Sebelumnya COUNT tanpa saringan
// ikut menghitung guru/siswa/kelas nonaktif dan kelas periode lama.
//
// - guru/siswa: aktif=1 dan tidak nonaktif di pusat.
// - kelas: aktif=1 dan periodenya cocok dengan periode aktif
//   (desain_raport). Kolom tahun/semester kosong (kelas lokal mode
//   mandiri lama) tetap terhitung; yang tegas periode lain tidak.
// - mapel: aktif=1 (sudah begitu sebelumnya).
// - nilai/catatan: baris periode aktif; nilai hanya yang terisi.

type Db = {
  query: (sql: string) => {
    get: (...params: any[]) => any;
    all: (...params: any[]) => any[];
  };
};

export function hitungStatistikDasbor(db: Db) {
  const d = db
    .query(
      "SELECT semester_aktif AS semester, tahun_ajaran_aktif AS tahun_ajaran FROM desain_raport WHERE id = 1"
    )
    .get() as any;
  const periode = {
    semester: d?.semester ?? "Ganjil",
    tahun_ajaran: d?.tahun_ajaran ?? "2026/2027",
  };
  const hitung = (sql: string, ...params: any[]) =>
    Number((db.query(sql).get(...params) as any).n);
  return {
    guru: hitung(
      `SELECT COUNT(*) n FROM guru
        WHERE COALESCE(aktif, 1) = 1
          AND COALESCE(central_status, 'aktif') <> 'nonaktif'`
    ),
    siswa: hitung(
      `SELECT COUNT(*) n FROM siswa
        WHERE COALESCE(aktif, 1) = 1
          AND COALESCE(central_status, 'aktif') <> 'nonaktif'`
    ),
    kelas: hitung(
      `SELECT COUNT(*) n FROM kelas
        WHERE COALESCE(aktif, 1) = 1
          AND (tahun_ajaran IS NULL OR tahun_ajaran = ?)
          AND (semester IS NULL OR semester = ?)`,
      periode.tahun_ajaran,
      periode.semester
    ),
    mapel: hitung("SELECT COUNT(*) n FROM mapel WHERE aktif = 1"),
    nilai: hitung(
      `SELECT COUNT(*) n FROM nilai
        WHERE tahun_ajaran = ? AND semester = ? AND nilai_angka IS NOT NULL`,
      periode.tahun_ajaran,
      periode.semester
    ),
    catatan: hitung(
      "SELECT COUNT(*) n FROM catatan_raport WHERE tahun_ajaran = ? AND semester = ?",
      periode.tahun_ajaran,
      periode.semester
    ),
    periode,
  };
}
