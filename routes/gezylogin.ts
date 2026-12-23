// GezyRaport 1.1.0 — rute SSO GezyLogin + sinkronisasi Directory.
//
//   GET  /auth/sso/start            mulai SSO (PKCE + state)
//   GET  /auth/callback             callback OIDC, JIT/tautan/sesi
//   POST /api/directory-sync/knock  ketukan autosync (hanya sinyal)
//   GET  /api/aplikasi              pengalih aplikasi (login)
//   /api/admin/gezylogin/*          status/simulasi/terapkan/mode/
//                                   penautan manual/antrean pending
//
// Mode mandiri (GEZYLOGIN_BASE_URL kosong): rute SSO menolak 404
// dengan pesan, knock menolak, pengalih kosong, menu sinkronisasi
// disembunyikan frontend — perilaku lama persis.
// Pemetaan peran: app_admin berlingkup -> admin titipan (JIT),
// guru -> guru penuh, pengawas/kepala_sekolah murni -> guru
// hanya-lihat (JIT), murid -> siswa tertaut
// dirinya, ortu -> siswa tertaut anaknya (children[] profil
// Directory terverifikasi saat JIT; sinkronisasi memelihara lewat
// parents[]). Admin/superadmin pusat murni TIDAK JIT: antrean
// tautan pending yang diselesaikan admin lokal dropdown nama.

import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { randomBytes } from "node:crypto";
import { db } from "../db";
import { createSession, getSessionUser, requireRole, setSessionCookie } from "../auth";
import { catatLog } from "../util";
import {
  authorizeUrl,
  decideSsoLink,
  gezyLoginConfig,
  isIntegrated,
  jenisTautanSiswa,
  newCodeVerifier,
  newSsoState,
  parseUserinfo,
  pkceChallenge,
  redirectUriUntuk,
  stateCocok,
  syncConfigured,
} from "../lib/sso";
import {
  GezyLoginClient,
  ambilDaftarAplikasi,
  jalankanSinkronisasi,
  kelolaMasterLokalAktif,
  selaraskanPenggunaTertaut,
  setModeSyncOtomatis,
  syncState,
  terimaKetukanSync,
} from "../lib/gezylogin";
import {
  FOTO_PUSAT_MAKS_BYTES,
  keputusanFotoPusat,
  tipeFotoDariBytes,
} from "../lib/foto-pusat";

const rute = new Hono();

function halamanGalat(c: any, judul: string, pesan: string, status = 403) {
  const esc = (s: string) =>
    s.replace(/[&<>"]/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[m]!));
  return c.html(
    `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(judul)} — GezyRaport</title><link rel="icon" type="image/svg+xml" href="/favicon.svg?v=20261221a"><link rel="stylesheet" href="/css/style.css"></head>
<body><div class="login-wrap"><div class="login-card">
<h1>🎓 GezyRaport</h1><h2>${esc(judul)}</h2><p>${esc(pesan)}</p>
<p><a class="btn gold" href="/login.html">Ke halaman masuk</a></p>
</div></div></body></html>`,
    status,
  );
}

rute.get("/auth/sso/start", (c) => {
  const cfg = gezyLoginConfig();
  if (!isIntegrated(cfg))
    return halamanGalat(c, "SSO belum aktif",
      "GezyRaport ini masih mode mandiri (integrasi GezyLogin belum dikonfigurasi). Masuk dengan username lokal.", 404);
  const state = newSsoState();
  const verifier = newCodeVerifier();
  const origin = new URL(c.req.url).origin;
  const opsi = {
    httpOnly: true, path: "/auth", sameSite: "Lax" as const, maxAge: 600,
    secure: process.env.COOKIE_SECURE === "1",
  };
  setCookie(c, "gezyraport_sso_state", state, opsi);
  setCookie(c, "gezyraport_sso_verifier", verifier, opsi);
  return c.redirect(authorizeUrl(cfg, redirectUriUntuk(cfg, origin), state, pkceChallenge(verifier)));
});

/** Tautkan akun siswa ke data siswa (murid: dirinya; ortu: anaknya). */
async function tautkanSiswaSso(
  userId: number,
  sub: string,
  username: string,
  nama: string,
  roles: string[],
): Promise<string | null> {
  const jenis = jenisTautanSiswa(roles);
  if (!jenis) return null;
  if (jenis === "murid") {
    let siswa = db.query("SELECT * FROM siswa WHERE central_user_id = ?").get(Number(sub)) as any;
    if (!siswa)
      siswa = db.query("SELECT * FROM siswa WHERE nis = ? AND central_user_id IS NULL").get(username) as any;
    if (siswa) {
      db.query("UPDATE siswa SET central_user_id = COALESCE(central_user_id, ?) WHERE id = ?")
        .run(Number(sub), siswa.id);
    } else {
      const bentrok = db.query("SELECT id FROM siswa WHERE nis = ?").get(username) as any;
      if (bentrok) return "NIS akun Anda sudah dipakai data siswa yang tertaut ke akun lain. Hubungi admin.";
      const info: any = db.query(
        "INSERT INTO siswa (nis, nama, central_user_id, central_status, aktif) VALUES (?, ?, ?, 'aktif', 1)",
      ).run(username, nama, Number(sub));
      siswa = { id: Number(info.lastInsertRowid) };
    }
    db.query(
      "INSERT INTO siswa_links (user_id, siswa_id, jenis) VALUES (?, ?, 'murid') ON CONFLICT(user_id, siswa_id) DO UPDATE SET jenis = 'murid'",
    ).run(userId, siswa.id);
    return null;
  }
  // Ortu: anak dari profil Directory children[] terverifikasi
  // (butuh secret klien confidential; tanpa itu sinkronisasi yang
  // mengisi lewat parents[]).
  const cfg = gezyLoginConfig();
  if (!syncConfigured(cfg)) return null;
  try {
    const client = new GezyLoginClient(cfg);
    const profil = await client.userProfile(Number(sub));
    const anak: any[] = Array.isArray(profil?.children) ? profil.children : [];
    for (const a of anak) {
      if (a?.sub == null) continue;
      let siswa = db.query("SELECT * FROM siswa WHERE central_user_id = ?").get(Number(a.sub)) as any;
      if (!siswa && a.nis)
        siswa = db.query("SELECT * FROM siswa WHERE nis = ? AND central_user_id IS NULL").get(String(a.nis)) as any;
      if (!siswa && a.username)
        siswa = db.query("SELECT * FROM siswa WHERE nis = ? AND central_user_id IS NULL").get(String(a.username)) as any;
      if (!siswa) continue; // anak belum tersinkron; sinkronisasi menyusul
      db.query("UPDATE siswa SET central_user_id = COALESCE(central_user_id, ?) WHERE id = ?")
        .run(Number(a.sub), siswa.id);
      db.query(
        "INSERT INTO siswa_links (user_id, siswa_id, jenis) VALUES (?, ?, 'ortu') ON CONFLICT(user_id, siswa_id) DO UPDATE SET jenis = 'ortu'",
      ).run(userId, siswa.id);
    }
  } catch { /* profil gagal: tautan diisi sinkronisasi */ }
  return null;
}

rute.get("/auth/callback", async (c) => {
  const cfg = gezyLoginConfig();
  if (!isIntegrated(cfg))
    return halamanGalat(c, "SSO belum aktif", "GezyRaport ini masih mode mandiri. Masuk dengan username lokal.", 404);
  const stateCookie = getCookie(c, "gezyraport_sso_state");
  const verifier = getCookie(c, "gezyraport_sso_verifier");
  deleteCookie(c, "gezyraport_sso_state", { path: "/auth" });
  deleteCookie(c, "gezyraport_sso_verifier", { path: "/auth" });
  if (c.req.query("error"))
    return halamanGalat(c, "Masuk dibatalkan",
      "GezyLogin mengembalikan galat atau persetujuan dibatalkan. Silakan coba lagi dari portal atau tombol Masuk dengan GezyLogin.", 400);
  if (!stateCocok(stateCookie, c.req.query("state")) || !verifier)
    return halamanGalat(c, "Tautan masuk tidak valid",
      "State SSO tidak cocok atau sudah kedaluwarsa. Mulai lagi dari tombol Masuk dengan GezyLogin.", 400);
  const code = c.req.query("code") ?? "";
  const origin = new URL(c.req.url).origin;
  let identitas;
  let tokenPengguna = "";
  try {
    const tokenRes = await fetch(`${cfg.baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUriUntuk(cfg, origin),
        client_id: cfg.clientId,
        ...(cfg.clientSecret ? { client_secret: cfg.clientSecret } : {}),
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const tokenData: any = await tokenRes.json().catch(() => ({}));
    tokenPengguna = tokenData.access_token ?? "";
    if (!tokenRes.ok || !tokenData.access_token)
      return halamanGalat(c, "Masuk gagal", "Kode otorisasi ditolak GezyLogin. Silakan coba lagi; bila berulang, hubungi admin.", 502);
    const infoRes = await fetch(`${cfg.baseUrl}/oauth/userinfo`, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!infoRes.ok)
      return halamanGalat(c, "Masuk gagal", "Identitas tidak bisa diambil dari GezyLogin. Silakan coba lagi; bila berulang, hubungi admin.", 502);
    identitas = parseUserinfo(await infoRes.json().catch(() => null), cfg.baseUrl);
  } catch {
    return halamanGalat(c, "GezyLogin tidak terjangkau",
      "GezyRaport tidak bisa menghubungi GezyLogin saat ini. Coba lagi sebentar lagi, atau masuk dengan username lokal.", 502);
  }
  if (!identitas)
    return halamanGalat(c, "Masuk gagal", "Identitas dari GezyLogin tidak lengkap. Hubungi admin.", 502);

  const linkedUser = db.query("SELECT * FROM users WHERE central_user_id = ?").get(Number(identitas.sub)) as any;
  const usernameUser = db.query("SELECT * FROM users WHERE username = ?").get(identitas.username) as any;
  const keputusan = decideSsoLink({
    sub: identitas.sub, roles: identitas.roles,
    linkedUser: linkedUser ?? null, usernameUser: usernameUser ?? null,
  });

  if (keputusan.jenis === "ditolak") {
    catatLog(c, "sso_ditolak", identitas.username);
    return halamanGalat(c, "Peran tidak diizinkan",
      "Akun GezyLogin Anda tidak punya peran guru, pengawas, kepala sekolah, murid, orang tua, atau app admin untuk GezyRaport. Hubungi admin sekolah.");
  }
  if (keputusan.jenis === "pending") {
    db.query(
      `INSERT INTO sso_tautan_pending (central_user_id, username, nama, roles, status, terakhir_terlihat)
       VALUES (?, ?, ?, ?, 'PENDING', datetime('now'))
       ON CONFLICT(central_user_id) DO UPDATE SET username = excluded.username,
         nama = excluded.nama, roles = excluded.roles, status = 'PENDING',
         terakhir_terlihat = excluded.terakhir_terlihat`,
    ).run(Number(identitas.sub), identitas.username, identitas.name, JSON.stringify(identitas.roles));
    catatLog(c, "sso_pending", identitas.username);
    return halamanGalat(c, "Menunggu penautan admin",
      "Akun admin GezyLogin Anda belum tertaut ke akun GezyRaport. Minta admin lokal menautkannya di menu Sinkronisasi GezyLogin > Antrean tautan SSO, lalu coba masuk lagi.");
  }
  if (keputusan.jenis === "konflik") {
    catatLog(c, "sso_konflik", identitas.username);
    return halamanGalat(c, "Akun bentrok", `${keputusan.alasan} Hubungi admin untuk membetulkannya; Anda belum masuk ke GezyRaport.`, 409);
  }
  if (keputusan.jenis === "nonaktif")
    return halamanGalat(c, "Akun nonaktif",
      "Pengguna GezyRaport yang tertaut ke akun GezyLogin ini sedang nonaktif. Hubungi admin.");

  let userId: number;
  if (keputusan.jenis === "jit") {
    const hash = await Bun.password.hash(`sso-jit:${randomBytes(32).toString("hex")}`, { algorithm: "argon2id" });
    const info: any = db.query(
      "INSERT INTO users (username, password_hash, role, created_at, aktif, central_user_id, central_status, central_roles, admin_dari_pusat) VALUES (?, ?, ?, datetime('now'), 1, ?, 'aktif', ?, ?)",
    ).run(identitas.username, hash, keputusan.peran, Number(identitas.sub),
      JSON.stringify(identitas.roles), identitas.roles.includes("app_admin") ? 1 : 0);
    userId = Number(info.lastInsertRowid);
    catatLog(c, "sso_jit", `${identitas.username} (${keputusan.peran})`, { id: userId, username: identitas.username, role: keputusan.peran });
    if (keputusan.peran === "guru" || keputusan.peran === "admin") {
      // Profil guru untuk guru/app_admin (ampuhan/flag diatur lokal).
      let guru = db.query("SELECT * FROM guru WHERE central_user_id = ?").get(Number(identitas.sub)) as any;
      if (guru) db.query("UPDATE guru SET user_id = COALESCE(user_id, ?) WHERE id = ?").run(userId, guru.id);
      else if (keputusan.peran === "guru")
        db.query("INSERT INTO guru (user_id, nama, central_user_id, central_status, aktif) VALUES (?, ?, ?, 'aktif', 1)")
          .run(userId, identitas.name, Number(identitas.sub));
    }
  } else {
    userId = Number(keputusan.user.id);
    if (keputusan.jenis === "tautkan") {
      try {
        db.query("UPDATE users SET central_user_id = ? WHERE id = ?").run(Number(identitas.sub), userId);
      } catch {
        return halamanGalat(c, "Akun bentrok",
          "Pengguna lokal ini baru saja tertaut ke akun GezyLogin lain. Hubungi admin.", 409);
      }
      catatLog(c, "taut_sso", identitas.username, { id: userId, username: identitas.username, role: keputusan.user.role });
    }
    const sebelum = db.query("SELECT role FROM users WHERE id = ?").get(userId) as any;
    const hasil = selaraskanPenggunaTertaut(db, userId, identitas.roles);
    if (hasil.peranBaru && hasil.peranBaru !== sebelum?.role)
      catatLog(c, "peran_sso_selaras", `${sebelum?.role} -> ${hasil.peranBaru}`,
        { id: userId, username: identitas.username, role: hasil.peranBaru });
    if (hasil.catatan) catatLog(c, "peran_sso_tahan_admin_terakhir", hasil.catatan,
      { id: userId, username: identitas.username, role: sebelum?.role });
    // Guru tertaut yang belum punya profil guru: buatkan (nama saja).
    const peranKini = (db.query("SELECT role FROM users WHERE id = ?").get(userId) as any)?.role;
    if (peranKini === "guru" && !db.query("SELECT id FROM guru WHERE user_id = ?").get(userId)) {
      let guru = db.query("SELECT * FROM guru WHERE central_user_id = ?").get(Number(identitas.sub)) as any;
      if (guru) db.query("UPDATE guru SET user_id = COALESCE(user_id, ?) WHERE id = ?").run(userId, guru.id);
      else db.query("INSERT INTO guru (user_id, nama, central_user_id, central_status, aktif) VALUES (?, ?, ?, 'aktif', 1)")
        .run(userId, identitas.name, Number(identitas.sub));
    }
  }
  const galatTaut = await tautkanSiswaSso(userId, identitas.sub, identitas.username, identitas.name, identitas.roles);
  if (galatTaut) return halamanGalat(c, "Akun bentrok", galatTaut, 409);
  // Klaim picture (1.2.4, kontrak GezyLogin §7i): picture bukan
  // tautan publik, salin berkasnya server-ke-server dengan token
  // pengguna sendiri; header menyajikan salinan lokal. Klaim
  // absen tidak menyentuh apa pun; picture null sesudah pernah
  // berfoto menghapus salinan; foto lokal lama utuh selama belum
  // mengatur foto di pusat. Gagal salin tidak menggagalkan login.
  if (identitas.adaKlaimPicture) {
    try {
      const lama = db
        .query(
          `SELECT foto_pusat IS NOT NULL AS punya_salinan, foto_pusat_updated_at
           FROM users WHERE id = ?`,
        )
        .get(userId) as any;
      const keputusan = keputusanFotoPusat({
        hasPhoto: identitas.picture !== null,
        photoUpdatedAt: identitas.pictureUpdatedAt,
        punyaSalinan: Number(lama?.punya_salinan ?? 0) === 1,
        tersimpanUpdatedAt: lama?.foto_pusat_updated_at ?? null,
      });
      if (keputusan === "ambil" && identitas.picture && tokenPengguna) {
        const resFoto = await fetch(identitas.picture, {
          headers: { Authorization: `Bearer ${tokenPengguna}` },
          signal: AbortSignal.timeout(10000),
        });
        if (resFoto.ok) {
          const bytes = new Uint8Array(await resFoto.arrayBuffer());
          const tipe =
            bytes.byteLength <= FOTO_PUSAT_MAKS_BYTES
              ? tipeFotoDariBytes(bytes)
              : null;
          if (tipe) {
            db.query(
              `UPDATE users SET central_picture_url = ?, foto_pusat = ?,
                      foto_pusat_tipe = ?, foto_pusat_updated_at = ?
               WHERE id = ?`,
            ).run(
              identitas.picture,
              Buffer.from(bytes),
              tipe,
              identitas.pictureUpdatedAt,
              userId,
            );
          }
        }
      } else if (keputusan === "hapus") {
        db.query(
          `UPDATE users SET central_picture_url = NULL, foto_pusat = NULL,
                  foto_pusat_tipe = NULL, foto_pusat_updated_at = ?
           WHERE id = ?`,
        ).run(identitas.pictureUpdatedAt, userId);
      } else {
        db.query("UPDATE users SET central_picture_url = ? WHERE id = ?").run(
          identitas.picture,
          userId,
        );
      }
    } catch {
      /* login tetap jalan; sinkronisasi berikutnya menyalin foto */
    }
  }
  db.query("DELETE FROM sso_tautan_pending WHERE central_user_id = ?").run(Number(identitas.sub));
  const sid = createSession(userId);
  setSessionCookie(c, sid);
  const u = db.query("SELECT username, role FROM users WHERE id = ?").get(userId) as any;
  catatLog(c, "login_sso", undefined, { id: userId, username: u?.username, role: u?.role });
  return c.redirect("/");
});

// Ketukan autosync pusat: HANYA sinyal, isi body tidak dipercaya.
rute.post("/api/directory-sync/knock", async (c) => {
  const raw = await c.req.text().catch(() => "");
  const hasil = terimaKetukanSync(() => db, raw, c.req.header("x-gezy-signature"), gezyLoginConfig(), fetch);
  return c.json({ ok: hasil.diterima, pesan: hasil.pesan }, hasil.status as any);
});

// Pengalih aplikasi untuk pengguna login.
rute.get("/api/aplikasi", async (c) => {
  const u = getSessionUser(c);
  if (!u) return c.json({ error: "Belum login" }, 401);
  const cfg = gezyLoginConfig();
  if (!isIntegrated(cfg)) return c.json({ apps: [], portal: null, terintegrasi: false });
  const daftar = await ambilDaftarAplikasi(db, u, cfg);
  return c.json({ ...daftar, terintegrasi: true });
});

// ---------- Admin: sinkronisasi GezyLogin ----------
const adminSync = new Hono();
adminSync.use(requireRole("admin"));

adminSync.get("/status", (c) => {
  const cfg = gezyLoginConfig();
  const st = syncState(db);
  const pending = db.query(
    "SELECT * FROM sso_tautan_pending WHERE status = 'PENDING' ORDER BY terakhir_terlihat DESC",
  ).all() as any[];
  const penggunaLokal = db.query(
    `SELECT u.id, u.username, u.role, g.nama AS guru_nama, s.nama AS siswa_nama
     FROM users u LEFT JOIN guru g ON g.user_id = u.id LEFT JOIN siswa s ON s.user_id = u.id
     WHERE u.central_user_id IS NULL AND u.aktif = 1 ORDER BY u.username`,
  ).all();
  const guruLokal = db.query(
    "SELECT id, nama, nip FROM guru WHERE central_user_id IS NULL AND aktif = 1 ORDER BY nama",
  ).all();
  const siswaLokal = db.query(
    "SELECT id, nama, nis FROM siswa WHERE central_user_id IS NULL AND aktif = 1 ORDER BY nama",
  ).all();
  return c.json({
    terintegrasi: isIntegrated(cfg),
    base_url: cfg.baseUrl || null,
    client_id: cfg.clientId,
    secret_terisi: !!cfg.clientSecret,
    kelola_lokal_aktif: kelolaMasterLokalAktif(db, cfg),
    state: st,
    pending: pending.map((p) => ({ ...p, roles: safeParse(p.roles) })),
    pengguna_lokal: penggunaLokal,
    guru_lokal: guruLokal,
    siswa_lokal: siswaLokal,
  });
});

function safeParse(v: any): any {
  try { return typeof v === "string" ? JSON.parse(v) : v; } catch { return v; }
}

async function jalankanDariAdmin(c: any, mode: "simulasi" | "terapkan") {
  const cfg = gezyLoginConfig();
  if (!syncConfigured(cfg))
    return c.json({ error: "Sinkronisasi belum dikonfigurasi: GEZYLOGIN_BASE_URL/GEZYLOGIN_CLIENT_SECRET belum lengkap di .env." }, 400);
  const laporan = await jalankanSinkronisasi(db, { mode, trigger: "manual", cfg });
  catatLog(c, `sinkronisasi_${mode}`,
    `${laporan.status}, ${laporan.jumlah_gagal} Baris Gagal`);
  return c.json(laporan, laporan.berjalan ? 409 : 200);
}
adminSync.post("/simulasi", (c) => jalankanDariAdmin(c, "simulasi"));
adminSync.post("/terapkan", (c) => jalankanDariAdmin(c, "terapkan"));

adminSync.post("/mode", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const mode = body?.mode === "manual" ? "manual" : "otomatis";
  setModeSyncOtomatis(db, mode);
  catatLog(c, "sinkronisasi_mode", mode);
  return c.json({ ok: true, mode });
});

/**
 * Penautan manual dari hasil Simulasi: guru pusat -> guru lokal
 * (dropdown nama) atau murid pusat -> siswa lokal. Profil pusat
 * diverifikasi lewat Directory sebelum menaut.
 */
adminSync.post("/tautkan-manual", async (c) => {
  const cfg = gezyLoginConfig();
  if (!syncConfigured(cfg))
    return c.json({ error: "Sinkronisasi belum dikonfigurasi." }, 400);
  const body = await c.req.json().catch(() => ({}));
  const sub = Number(body?.sub);
  const jenis = String(body?.jenis ?? "");
  const lokalId = Number(body?.lokal_id);
  if (!sub || !lokalId || !["guru", "murid"].includes(jenis))
    return c.json({ error: "Pilihan penautan tidak lengkap." }, 400);
  let profil: any;
  try {
    profil = await new GezyLoginClient(cfg).userProfile(sub);
  } catch (e: any) {
    return c.json({ error: `Profil pusat tidak bisa diverifikasi: ${e?.message ?? e}` }, 502);
  }
  if (jenis === "murid") {
    const siswa = db.query("SELECT * FROM siswa WHERE id = ? AND central_user_id IS NULL").get(lokalId) as any;
    if (!siswa) return c.json({ error: "Siswa lokal tidak ditemukan atau sudah tertaut." }, 404);
    db.query("UPDATE siswa SET central_user_id = ? WHERE id = ?").run(sub, lokalId);
    catatLog(c, "taut_manual", `murid ${siswa.nama} -> pusat ${profil?.username ?? sub}`);
    return c.json({ ok: true, pesan: `Murid ${siswa.nama} tertaut ke GezyLogin. Jalankan Simulasi lagi untuk memeriksa sisanya.` });
  }
  const guru = db.query("SELECT * FROM guru WHERE id = ? AND central_user_id IS NULL").get(lokalId) as any;
  if (!guru) return c.json({ error: "Guru lokal tidak ditemukan atau sudah tertaut." }, 404);
  db.query("UPDATE guru SET central_user_id = ? WHERE id = ?").run(sub, lokalId);
  if (guru.user_id)
    db.query("UPDATE users SET central_user_id = ? WHERE id = ? AND central_user_id IS NULL").run(sub, guru.user_id);
  catatLog(c, "taut_manual", `guru ${guru.nama} -> pusat ${profil?.username ?? sub}`);
  return c.json({ ok: true, pesan: `Guru ${guru.nama} tertaut ke GezyLogin. Jalankan Simulasi lagi untuk memeriksa sisanya.` });
});

// Antrean tautan SSO pending (admin/superadmin pusat murni).
adminSync.post("/pending/tautkan", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const sub = Number(body?.sub);
  const userId = Number(body?.user_id);
  const pending = db.query("SELECT * FROM sso_tautan_pending WHERE central_user_id = ? AND status = 'PENDING'").get(sub) as any;
  if (!pending) return c.json({ error: "Antrean tidak ditemukan." }, 404);
  const user = db.query("SELECT * FROM users WHERE id = ? AND central_user_id IS NULL").get(userId) as any;
  if (!user) return c.json({ error: "Pengguna lokal tidak ditemukan atau sudah tertaut." }, 404);
  db.query("UPDATE users SET central_user_id = ?, central_roles = ? WHERE id = ?")
    .run(sub, pending.roles, userId);
  db.query("DELETE FROM sso_tautan_pending WHERE central_user_id = ?").run(sub);
  catatLog(c, "taut_pending", `${pending.username} -> ${user.username}`);
  return c.json({ ok: true, pesan: `${pending.nama} tertaut ke pengguna ${user.username}. Ia bisa masuk lewat GezyLogin sekarang.` });
});
adminSync.post("/pending/tolak", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const sub = Number(body?.sub);
  db.query("UPDATE sso_tautan_pending SET status = 'DITOLAK' WHERE central_user_id = ?").run(sub);
  catatLog(c, "tolak_pending", String(sub));
  return c.json({ ok: true });
});
adminSync.post("/pending/hapus", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const sub = Number(body?.sub);
  db.query("DELETE FROM sso_tautan_pending WHERE central_user_id = ?").run(sub);
  return c.json({ ok: true });
});

rute.route("/api/admin/gezylogin", adminSync);

export default rute;
