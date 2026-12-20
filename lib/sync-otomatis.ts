// GezyRaport — sinkronisasi otomatis data master GezyLogin (1.1.0),
// logika murni pola keluarga Gezy (GezyDafnil lib/sync-otomatis.ts).
//
// Kontrak bersama GezyLogin <-> klien:
//   pusat : GET  /api/directory/version      -> {version, changed_at}
//           POST /api/directory/sync-status  (token client_credentials
//           directory:read; body {version, status, failed_rows,
//           message, duration_ms, trigger}; status
//           berhasil|sebagian|gagal|menunggu, trigger
//           ketukan|berkala|harian|manual|mulai)
//           Ketukan webhook ke POST /api/directory-sync/knock
//           dengan header X-Gezy-Signature: sha256=<hex HMAC body>.
//   klien : ketukan HANYA sinyal — isi body tidak dipercaya; klien
//           mengecek versi lalu menarik data dengan kredensial
//           sendiri lewat jalur terapkan yang sama dengan tombol
//           manual (src/gezylogin.ts jalankanSinkronisasi).
//
// Pemicu: cek saat aplikasi mulai (jeda singkat), berkala tiap
// 15 menit, paksa harian 01.00 WIB, ketukan webhook.
// GEZYLOGIN_AUTO_SYNC=0 mematikan semuanya (saklar UI + manual
// tetap jalan). Mode mandiri: tidak ada penjadwal sama sekali.
//
// Gerbang wajib: otomatis hanya sesudah terkonfigurasi (env
// GezyLogin + secret terisi) DAN sinkronisasi manual terapkan
// BERHASIL BERSIH pernah terjadi (tanpa Baris Gagal; simulasi
// tidak dihitung). Saklar Otomatis/Manual di halaman Sinkronisasi
// GezyLogin (admin), bawaan Otomatis sesudah gerbang lolos.
// Baris Gagal > 0 -> status 'sebagian', versi TIDAK maju,
// putaran berikutnya mencoba lagi.

import { createHmac, timingSafeEqual } from "node:crypto";

export type TriggerSyncOtomatis =
  | "ketukan"
  | "berkala"
  | "harian"
  | "manual"
  | "mulai";
export type StatusSyncOtomatis = "menunggu" | "berhasil" | "sebagian" | "gagal";
export type ModeSyncOtomatis = "otomatis" | "manual";

export const JEDA_MINIMUM_SINKRON_MS = 30_000;
export const INTERVAL_BERKALA_MS = 15 * 60_000;
export const JEDA_CEK_AWAL_MS = 10_000;
export const ANTI_SPAM_MENUNGGU_MS = 6 * 60 * 60_000;
/** Geseran menit cek berkala khas GezyRaport: :07, :22, :37, :52. */
export const OFFSET_MENIT_BERKALA = 7;

export function jadwalBerkalaBerikutnya(
  dari: Date,
  offsetMenit: number = OFFSET_MENIT_BERKALA,
): Date {
  const t = new Date(dari.getTime());
  t.setSeconds(0, 0);
  t.setMinutes(t.getMinutes() + 1);
  while (t.getMinutes() % 15 !== offsetMenit % 15) {
    t.setMinutes(t.getMinutes() + 1);
  }
  return t;
}

/** 01.00 WIB berikutnya sesudah `dari` (WIB = UTC+7 tetap). */
export function jadwalHarianBerikutnya(dari: Date): Date {
  const WIB_MS = 7 * 60 * 60_000;
  const wib = new Date(dari.getTime() + WIB_MS);
  const targetWib = Date.UTC(
    wib.getUTCFullYear(),
    wib.getUTCMonth(),
    wib.getUTCDate(),
    1, 0, 0, 0,
  );
  const target = targetWib - WIB_MS;
  return new Date(target > dari.getTime() ? target : target + 24 * 60 * 60_000);
}

export function perluSinkron(
  versiPusat: number,
  versiTerakhir: number | null,
  paksa: boolean,
): boolean {
  if (paksa) return true;
  if (versiTerakhir === null) return true;
  return versiPusat > versiTerakhir;
}

export type KeputusanCekOtomatis =
  | "dimatikan"
  | "manual"
  | "menunggu-konfigurasi"
  | "menunggu-gerbang"
  | "jalan";

/**
 * Gerbang satu putaran cek otomatis, urutan wajibnya: dimatikan env
 * -> saklar Manual -> belum terkonfigurasi -> gerbang manual awal
 * bersih belum lolos -> jalan. Selain 'jalan', tidak ada data yang
 * diterapkan.
 */
export function keputusanCekOtomatis(input: {
  dimatikan: boolean;
  mode: ModeSyncOtomatis;
  terkonfigurasi: boolean;
  gerbangLolos: boolean;
}): KeputusanCekOtomatis {
  if (input.dimatikan) return "dimatikan";
  if (input.mode === "manual") return "manual";
  if (!input.terkonfigurasi) return "menunggu-konfigurasi";
  if (!input.gerbangLolos) return "menunggu-gerbang";
  return "jalan";
}

export function statusDariJumlahGagal(jumlahGagal: number): StatusSyncOtomatis {
  return jumlahGagal > 0 ? "sebagian" : "berhasil";
}

/** Versi hanya maju bila bersih (tanpa Baris Gagal). */
export function versiMaju(jumlahGagal: number): boolean {
  return jumlahGagal === 0;
}

export function parseVersiPusat(
  body: unknown,
): { version: number; changedAt: string | null } | null {
  const b = body as { version?: unknown; changed_at?: unknown } | null;
  const version = Number(b?.version);
  if (!Number.isInteger(version) || version < 0) return null;
  return {
    version,
    changedAt: typeof b?.changed_at === "string" ? b.changed_at : null,
  };
}

export interface PayloadLaporanStatus {
  version: number;
  status: StatusSyncOtomatis;
  failed_rows: number;
  message: string;
  duration_ms: number;
  trigger: TriggerSyncOtomatis;
}

export function buatPayloadLaporanStatus(input: {
  version: number;
  status: StatusSyncOtomatis;
  failedRows: number;
  message: string;
  durationMs: number;
  trigger: TriggerSyncOtomatis;
}): PayloadLaporanStatus {
  return {
    version: input.version,
    status: input.status,
    failed_rows: Math.max(0, Math.trunc(input.failedRows)),
    message: String(input.message ?? "").slice(0, 500),
    duration_ms: Math.max(0, Math.round(input.durationMs)),
    trigger: input.trigger,
  };
}

/**
 * Verifikasi X-Gezy-Signature ketukan: HMAC-SHA256 hex body mentah
 * dengan GEZYLOGIN_WEBHOOK_SECRET, boleh berawalan 'sha256='.
 * Secret kosong -> terima sebagai sinyal saja (isinya tidak
 * dipakai; data tetap ditarik dengan kredensial sendiri).
 */
export function tandaTanganKetukanValid(
  bodyMentah: string,
  headerTandaTangan: string | null | undefined,
  secret: string,
): boolean {
  if (!secret) return true;
  const diberikan = String(headerTandaTangan ?? "")
    .trim()
    .toLowerCase()
    .replace(/^sha256=/, "");
  if (!/^[0-9a-f]{64}$/.test(diberikan)) return false;
  const diharapkan = createHmac("sha256", secret)
    .update(bodyMentah, "utf8")
    .digest("hex");
  return timingSafeEqual(Buffer.from(diberikan), Buffer.from(diharapkan));
}

export function sisaJedaSinkronMs(
  sinkronOtomatisTerakhirMulaiMs: number | null,
  sekarangMs: number,
): number {
  if (sinkronOtomatisTerakhirMulaiMs === null) return 0;
  return Math.max(
    0,
    JEDA_MINIMUM_SINKRON_MS - (sekarangMs - sinkronOtomatisTerakhirMulaiMs),
  );
}
