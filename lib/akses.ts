// GezyRaport 1.1.0 — akses raport per siswa & kelas binaan guru.
//
// Akun peran siswa bisa tertaut ke data siswa lewat tiga jalan:
//   * siswa.user_id — akun bersama lama murid+ortu (username=NIS),
//     tetap berlaku di mode mandiri maupun terintegrasi;
//   * siswa_links jenis 'murid' — akun murid pusat ke dirinya;
//   * siswa_links jenis 'ortu' — akun ortu pusat ke anaknya
//     (boleh lebih dari satu anak, pemilih di halaman Raport);
//   * siswa_links jenis 'manual' — penautan admin lokal.
// Kelas binaan guru untuk membuka raport satuan baca-saja:
// kelas yang diampu (guru_mapel), kelas walinya, dan kelas BK
// binaannya (bk_kelas) — BK murni dan wali non-mengajar yang
// tertaut pusat tidak lagi kena 403 (keputusan default 20 Des 2026).

import type { Database } from "bun:sqlite";

export interface SiswaTertaut {
  id: number;
  nama: string;
  nis: string;
  jenis: string;
}

export function siswaTertaut(db: Database, userId: number): SiswaTertaut[] {
  const rows = db
    .query(
      `SELECT s.id, s.nama, s.nis, 'bersama' AS jenis FROM siswa s WHERE s.user_id = ?
       UNION
       SELECT s.id, s.nama, s.nis, l.jenis FROM siswa_links l
       JOIN siswa s ON s.id = l.siswa_id WHERE l.user_id = ?
       ORDER BY jenis, nama`,
    )
    .all(userId, userId) as any[];
  // Satu siswa bisa muncul dua kali (akun bersama + tautan murid):
  // tampilkan sekali, jenis paling spesifik menang.
  const urutan: Record<string, number> = { murid: 0, ortu: 1, manual: 2, bersama: 3 };
  const byId = new Map<number, SiswaTertaut>();
  for (const r of rows) {
    const lama = byId.get(Number(r.id));
    if (!lama || (urutan[r.jenis] ?? 9) < (urutan[lama.jenis] ?? 9))
      byId.set(Number(r.id), { id: Number(r.id), nama: r.nama, nis: r.nis, jenis: r.jenis });
  }
  return [...byId.values()].sort((a, b) => a.nama.localeCompare(b.nama, "id"));
}

export function bolehAksesSiswa(db: Database, userId: number, siswaId: number): boolean {
  return siswaTertaut(db, userId).some((s) => s.id === Number(siswaId));
}

/** Kelas binaan guru: ampuhan + wali + BK. */
export function kelasBinaanGuru(db: Database, guruId: number): number[] {
  const rows = db
    .query(
      `SELECT kelas_id AS id FROM guru_mapel WHERE guru_id = ?
       UNION SELECT id FROM kelas WHERE wali_guru_id = ?
       UNION SELECT kelas_id AS id FROM bk_kelas WHERE guru_id = ?`,
    )
    .all(guruId, guruId, guruId) as any[];
  return rows.map((r) => Number(r.id));
}

export function guruBolehLihatKelas(db: Database, guruId: number, kelasId: number | null): boolean {
  if (kelasId == null) return false;
  return kelasBinaanGuru(db, guruId).includes(Number(kelasId));
}
