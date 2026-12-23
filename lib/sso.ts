// GezyRaport — SSO GezyLogin (1.1.0), logika murni tanpa database
// supaya bisa diuji unit. Pola keluarga Gezy (GezyDafnil lib/sso.ts).
//
// Alur: OAuth2 authorization code + PKCE S256 + state sekali pakai,
// server-side. Rute mulai seragam: GET /auth/sso/start; callback
// GET /auth/callback. Secret dikirim saat tukar code hanya bila
// GEZYLOGIN_CLIENT_SECRET diisi (klien confidential untuk Directory).
// Token GezyLogin dibuang sesudah userinfo diambil — sesi GezyRaport
// tetap sesi lokal biasa. Login lokal tetap jalan (mode mandiri
// untuk sekolah lain tanpa GezyLogin harus utuh).
//
// Mode mandiri: GEZYLOGIN_BASE_URL kosong -> SSO tidak ditawarkan
// sama sekali (tombol disembunyikan, rute menolak). Tidak ada
// bawaan domain pusat: alamat pusat dan redirect URI murni dari
// env (redirect URI
// kosong = diturunkan dari origin permintaan saat itu).
//
// Pemetaan peran (keputusan default Pak Gun 20 Des 2026):
//   app_admin berlingkup GezyRaport -> admin (titipan pusat)
//   guru                         -> guru penuh
//   pengawas/kepala_sekolah murni -> guru HANYA LIHAT (1.2.2,
//     keputusan Pak Gun 23 Des 2026): cakupan lihat semua kelas,
//     mutasi ditolak server; merangkap guru/admin tetap penuh
//   murid                        -> siswa tertaut muridnya
//   ortu                         -> siswa tertaut anaknya
//   admin/superadmin pusat murni -> TIDAK JIT; antrean tautan
//     pending yang diselesaikan admin lokal dengan dropdown nama,
//     supaya tidak ada akun admin otomatis dari pusat.
// Akun siswa bersama murid+ortu lokal (username=NIS) tetap ada
// untuk mode mandiri; akun ortu pusat terpisah, tertaut anaknya.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { normalisasiPicture } from "./foto-pusat";

export type PeranLokal = "admin" | "guru" | "siswa";

export interface GezyLoginConfig {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  school: string;
  redirectUri: string;
  autoSyncOff: boolean;
}

export function gezyLoginConfig(
  env: Record<string, string | undefined> = process.env,
): GezyLoginConfig {
  const auto = String(env.GEZYLOGIN_AUTO_SYNC ?? "").trim().toLowerCase();
  return {
    baseUrl: (env.GEZYLOGIN_BASE_URL ?? env.GEZYLOGIN_ISSUER ?? "")
      .trim()
      .replace(/\/+$/, ""),
    clientId: (env.GEZYLOGIN_CLIENT_ID ?? "").trim() || "gezyraport",
    clientSecret: env.GEZYLOGIN_CLIENT_SECRET ?? "",
    webhookSecret: env.GEZYLOGIN_WEBHOOK_SECRET ?? "",
    // Tanpa bawaan nama sekolah: kosong = parameter school tidak
    // dikirim ke Directory (pusat memakai sekolah bawaannya).
    school: (env.GEZYLOGIN_SCHOOL ?? "").trim(),
    redirectUri: (env.GEZYLOGIN_REDIRECT_URI ?? "").trim(),
    autoSyncOff: auto === "0" || auto === "false" || auto === "off",
  };
}

/** Terintegrasi = alamat GezyLogin terisi. Kosong = mandiri utuh. */
export function isIntegrated(cfg: GezyLoginConfig = gezyLoginConfig()): boolean {
  return cfg.baseUrl !== "";
}

/** Sinkronisasi Directory butuh secret klien confidential. */
export function syncConfigured(cfg: GezyLoginConfig = gezyLoginConfig()): boolean {
  return isIntegrated(cfg) && cfg.clientSecret !== "";
}

/** Redirect URI callback: env, atau origin permintaan + /auth/callback. */
export function redirectUriUntuk(cfg: GezyLoginConfig, origin: string): string {
  return cfg.redirectUri || `${origin.replace(/\/+$/, "")}/auth/callback`;
}

/** Identitas dari GET /oauth/userinfo GezyLogin. */
export interface GezyLoginUser {
  sub: string;
  username: string;
  name: string;
  roles: string[];
  /** URL Directory foto pusat dari klaim picture (1.2.4, kontrak
   * GezyLogin §7i; bukan tautan publik — disalin server-side). */
  picture: string | null;
  adaKlaimPicture: boolean;
  pictureUpdatedAt: string | null;
}

export function punyaPeran(roles: string[], ...nama: string[]): boolean {
  return nama.some((n) => roles.includes(n));
}

/** app_admin berlingkup aplikasi ini (peran efektif admin titipan). */
export function adminTitipanPusat(roles: string[]): boolean {
  return roles.includes("app_admin");
}

export function kepsekPusat(roles: string[]): boolean {
  return roles.includes("kepala_sekolah");
}

/**
 * Hanya-lihat: pengawas/kepala_sekolah MURNI (tanpa guru/admin/
 * superadmin/app_admin). Diturunkan dari peran pusat tiap login/
 * sinkronisasi lewat users.central_roles — tanpa kolom/migrasi
 * baru. Guru yang merangkap pengawas/kepsek tetap guru penuh.
 */
export function hanyaLihatDariRoles(roles: string[]): boolean {
  return (
    punyaPeran(roles, "pengawas", "kepala_sekolah") &&
    !punyaPeran(roles, "guru", "admin", "superadmin", "app_admin")
  );
}

/** Sama, dari JSON users.central_roles tersimpan (null/rusak = false). */
export function hanyaLihatDariCentralRoles(
  centralRoles: string | null | undefined,
): boolean {
  if (!centralRoles) return false;
  try {
    const roles = JSON.parse(centralRoles);
    return Array.isArray(roles) && hanyaLihatDariRoles(roles.map(String));
  } catch {
    return false;
  }
}

/**
 * Peran lokal dari peran pusat; null bila tidak memberi peran
 * GezyRaport (peran tak dikenal / tu murni). Pengawas/kepsek
 * murni memetakan guru (hanya-lihat, lihat hanyaLihatDariRoles).
 * Admin/
 * superadmin pusat murni memetakan admin di sini, tetapi JIT-nya
 * ditahan (lihat peranJit) — pemetaan ini untuk pengguna tertaut.
 */
export function peranLokalDariRoles(roles: string[]): PeranLokal | null {
  if (punyaPeran(roles, "app_admin", "admin", "superadmin")) return "admin";
  if (punyaPeran(roles, "guru", "kepala_sekolah", "pengawas")) return "guru";
  if (punyaPeran(roles, "murid", "ortu")) return "siswa";
  return null;
}

/** Makna tautan siswa: akun murid atau akun ortu. */
export function jenisTautanSiswa(roles: string[]): "murid" | "ortu" | null {
  if (roles.includes("murid")) return "murid";
  if (roles.includes("ortu")) return "ortu";
  return null;
}

/**
 * Peran JIT untuk akun tak dikenal. app_admin berlingkup JIT admin
 * (penempatan superadmin di pusat adalah izinnya); guru JIT guru,
 * pengawas/kepsek murni JIT guru hanya-lihat; murid/ortu JIT
 * siswa. Admin/superadmin pusat murni
 * TIDAK JIT (pending), kecuali ia juga guru/kepsek/pengawas/murid/ortu —
 * maka peran non-adminnya yang dipakai, bukan adminnya.
 */
export function peranJit(roles: string[]): PeranLokal | null {
  if (roles.includes("app_admin")) return "admin";
  if (punyaPeran(roles, "guru", "kepala_sekolah", "pengawas")) return "guru";
  if (punyaPeran(roles, "murid", "ortu")) return "siswa";
  return null;
}

export interface PenggunaLokalSso {
  id: number;
  username: string;
  role: string;
  aktif: number;
  central_user_id?: number | null;
  central_status?: string | null;
  admin_dari_pusat?: number | null;
}

export type KeputusanSso =
  | { jenis: "masuk-tertaut"; user: PenggunaLokalSso }
  | { jenis: "tautkan"; user: PenggunaLokalSso }
  | { jenis: "jit"; peran: PeranLokal }
  | { jenis: "konflik"; user: PenggunaLokalSso; alasan: string }
  | { jenis: "nonaktif"; user: PenggunaLokalSso }
  | { jenis: "ditolak" }
  | { jenis: "pending" };

/**
 * Penyelarasan peran pengguna tertaut sesudah masuk/sinkronisasi:
 * naik guru/siswa -> admin bila pusat mengirim app_admin;
 * turun admin -> guru hanya bila admin itu titipan pusat dan pusat
 * kini hanya memberi guru/kepsek; akun siswa yang ternyata guru/
 * kepsek pusat naik menjadi guru.
 * Admin lokal murni tidak pernah diturunkan. Mengembalikan peran
 * baru, atau null bila tidak berubah.
 */
export function peranSelarasTertaut(
  user: Pick<PenggunaLokalSso, "role" | "admin_dari_pusat">,
  roles: string[],
): PeranLokal | null {
  const jit = peranJit(roles);
  if (!jit) return null; // admin pusat murni: peran lokal tidak diubah
  if (jit === "admin") return user.role === "admin" ? null : "admin";
  if (user.role === "admin") {
    return user.admin_dari_pusat && jit === "guru" ? "guru" : null;
  }
  if (user.role === "siswa" && jit === "guru") return "guru";
  if (user.role === "guru" && jit === "siswa") return null; // jangan turunkan guru lokal
  return null;
}

/** Penjaga admin aktif terakhir: true bila boleh turun dari admin. */
export function bolehTurunDariAdmin(jumlahAdminAktif: number): boolean {
  return jumlahAdminAktif > 1;
}

export function decideSsoLink(input: {
  sub: string;
  roles: string[];
  linkedUser: PenggunaLokalSso | null;
  usernameUser: PenggunaLokalSso | null;
}): KeputusanSso {
  const { sub, roles, linkedUser, usernameUser } = input;
  if (!peranLokalDariRoles(roles)) return { jenis: "ditolak" };
  if (linkedUser) {
    if (!linkedUser.aktif || linkedUser.central_status === "nonaktif")
      return { jenis: "nonaktif", user: linkedUser };
    return { jenis: "masuk-tertaut", user: linkedUser };
  }
  if (usernameUser) {
    // Admin/superadmin pusat murni tidak menaut otomatis lewat
    // username sekalipun: antrean manual dropdown nama.
    if (!peranJit(roles)) return { jenis: "pending" };
    if (!usernameUser.aktif || usernameUser.central_status === "nonaktif")
      return { jenis: "nonaktif", user: usernameUser };
    if (
      usernameUser.central_user_id != null &&
      String(usernameUser.central_user_id) !== sub
    ) {
      return {
        jenis: "konflik",
        user: usernameUser,
        alasan:
          "Pengguna lokal dengan username itu sudah tertaut ke akun GezyLogin lain.",
      };
    }
    return { jenis: "tautkan", user: usernameUser };
  }
  const jit = peranJit(roles);
  if (jit) return { jenis: "jit", peran: jit };
  return { jenis: "pending" };
}

// ---------- PKCE & state ----------

function base64url(buf: Buffer): string {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function newSsoState(): string {
  return base64url(randomBytes(32));
}

export function newCodeVerifier(): string {
  return base64url(randomBytes(32));
}

export function pkceChallenge(verifier: string): string {
  return base64url(createHash("sha256").update(verifier).digest());
}

export function stateCocok(
  dariCookie: string | undefined | null,
  dariQuery: string | undefined | null,
): boolean {
  if (!dariCookie || !dariQuery) return false;
  const a = Buffer.from(dariCookie);
  const b = Buffer.from(dariQuery);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function authorizeUrl(
  cfg: GezyLoginConfig,
  redirectUri: string,
  state: string,
  codeChallenge: string,
): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    scope: "openid",
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });
  return `${cfg.baseUrl}/oauth/authorize?${q.toString()}`;
}

/** Validasi bentuk respons userinfo; null bila tidak lengkap. */
export function parseUserinfo(data: unknown, baseUrl = ""): GezyLoginUser | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const sub = d.sub === undefined || d.sub === null ? "" : String(d.sub);
  const username = typeof d.username === "string" ? d.username : "";
  if (!sub || !username) return null;
  const klaim = normalisasiPicture(d.picture, baseUrl);
  return {
    sub,
    username,
    name: typeof d.name === "string" && d.name ? d.name : username,
    roles: Array.isArray(d.roles) ? d.roles.map(String) : [],
    picture: klaim.url,
    adaKlaimPicture: klaim.adaKlaim,
    pictureUpdatedAt:
      typeof d.picture_updated_at === "string" ? d.picture_updated_at : null,
  };
}
