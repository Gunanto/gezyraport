// Tes pertama GezyRaport (1.1.0): integrasi SSO GezyLogin penuh.
// Semua DB sementara (GEZYRAPORT_DB_PATH) + mock GezyLogin lokal;
// data/raport.db asli tidak pernah disentuh.

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dirUji = mkdtempSync(join(tmpdir(), "gezyraport-uji-"));
process.env.GEZYRAPORT_DB_PATH = join(dirUji, "utama.db");

const { bukaDb } = await import("../db");
const {
  decideSsoLink, gezyLoginConfig, isIntegrated, peranJit, peranLokalDariRoles,
} = await import("../lib/sso");
const {
  cekSinkronisasiOtomatis, jalankanSinkronisasi, kelolaMasterLokalAktif,
  syncState, terapkanSekolahPusat,
} = await import("../lib/gezylogin");
const { keputusanCekOtomatis, jadwalHarianBerikutnya } = await import("../lib/sync-otomatis");
const { siswaTertaut, guruBolehLihatKelas } = await import("../lib/akses");

const CFG = {
  baseUrl: "https://sso.contoh.sch.id", clientId: "gezyraport",
  clientSecret: "secret-uji", webhookSecret: "", school: "",
  redirectUri: "https://raport.contoh.sch.id/auth/callback", autoSyncOff: false,
};

// ---------- Mock pusat untuk sinkronisasi ----------
interface Pusat { version: number; school: any; staff: any[]; laporan: any[] }
function pusatAwal(): Pusat {
  return {
    version: 5,
    school: { name: "SMP Contoh", footer_text: "© SMP Contoh", local_master_management: true },
    staff: [
      { sub: 501, name: "Budi Pusat", username: "19800101", nip: "19800101", roles: ["guru"], status: "aktif" },
      { sub: 503, name: "App Admin", username: "appadmin1", nip: null, roles: ["app_admin", "admin"], status: "aktif" },
      { sub: 504, name: "Guru Tanpa Ampuhan", username: "guru504", nip: null, roles: ["guru"], status: "aktif" },
      { sub: 505, name: "Staf TU", username: "tu505", nip: null, roles: ["tu"], status: "aktif" },
    ],
    laporan: [],
  };
}
const PROFIL: Record<string, any> = {
  "601": { sub: 601, name: "Ahmad", username: "111", roles: ["murid"], status: "aktif", identities: [{ type: "NIS", value: "111" }], parents: [{ sub: 701, name: "Ortu Ahmad Siti", username: "ortu701" }] },
  "602": { sub: 602, name: "Siti", username: "112", roles: ["murid"], status: "aktif", identities: [{ type: "NIS", value: "112" }], parents: [{ sub: 701, name: "Ortu Ahmad Siti", username: "ortu701" }] },
  "603": { sub: 603, name: "Tanpa NIS", username: "murid603", roles: ["murid"], status: "aktif", identities: [], parents: [] },
  "701": { sub: 701, name: "Ortu Ahmad Siti", username: "ortu701", roles: ["ortu"], status: "aktif", identities: [], parents: [], children: [{ sub: 601, username: "111", nis: "111" }, { sub: 602, username: "112", nis: "112" }] },
};
function mockFetch(pusat: Pusat): typeof fetch {
  return (async (url: any, init: any = {}) => {
    const u = new URL(String(url));
    const json = (data: any, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
    if (u.pathname === "/oauth/token") return json({ access_token: "tok", expires_in: 900 });
    if (u.pathname === "/api/directory/periods/active")
      return json({ period: { id: 10, academic_year: "2026/2027", semester: "Genap", school: "SMP Contoh" } });
    if (u.pathname === "/api/directory/classes")
      return json({ classes: [
        { id: 100, code: "7.1", name: "7.1", level: "7", status: "aktif", wali: { sub: 501 } },
        { id: 101, code: "7.2", name: "7.2", level: "7", status: "aktif", wali: null },
      ] });
    if (u.pathname === "/api/directory/subjects") return json({ subjects: [{ id: 1, code: "MTK", name: "Matematika" }] });
    if (u.pathname === "/api/directory/teacher-assignments") return json({ assignments: [] });
    if (u.pathname === "/api/directory/student-enrollments")
      return json({ enrollments: [
        { id: 1, student_user_id: 601, class_id: 100, left_at: null, student_nama: "Ahmad" },
        { id: 2, student_user_id: 602, class_id: 100, left_at: null, student_nama: "Siti" },
        { id: 3, student_user_id: 603, class_id: 101, left_at: null, student_nama: "Tanpa NIS" },
      ] });
    if (u.pathname === "/api/directory/staff") return json({ staff: pusat.staff });
    if (u.pathname === "/api/directory/teachers") return json({ teachers: [] });
    if (u.pathname === "/api/directory/school") return json(pusat.school);
    if (u.pathname === "/api/directory/version") return json({ version: pusat.version, changed_at: null });
    if (u.pathname === "/api/directory/changes") return json({ events: [], last_event_id: pusat.version });
    if (u.pathname === "/api/directory/sync-status") { pusat.laporan.push(JSON.parse(init.body)); return json({ ok: true }); }
    const ks = u.pathname.match(/^\/api\/directory\/classes\/(\d+)\/students$/);
    if (ks) {
      const semua: Record<string, any[]> = {
        "100": [{ sub: 601, name: "Ahmad", username: "111", nis: "111" }, { sub: 602, name: "Siti", username: "112", nis: "112" }],
        "101": [{ sub: 603, name: "Tanpa NIS", username: "murid603", nis: null }],
      };
      return json({ students: semua[ks[1]!] ?? [] });
    }
    const pr = u.pathname.match(/^\/api\/directory\/users\/(\d+)$/);
    if (pr) { const p = PROFIL[pr[1]!]; return p ? json({ user: p }) : json({ error: "tidak ada" }, 404); }
    return json({ error: "tidak dikenal" }, 404);
  }) as typeof fetch;
}

function dbBaru(nama: string) {
  const db = bukaDb(join(dirUji, nama));
  db.query("INSERT INTO desain_raport (id, nama_sekolah, semester_aktif, tahun_ajaran_aktif, kop_path) VALUES (1, 'SMP Lokal', 'Ganjil', '2026/2027', '/uploads/kop.png')").run();
  return db;
}

describe("pemetaan peran SSO", () => {
  test("peran pusat -> lokal + JIT", () => {
    expect(peranLokalDariRoles(["app_admin"])).toBe("admin");
    expect(peranLokalDariRoles(["admin"])).toBe("admin");
    expect(peranLokalDariRoles(["superadmin"])).toBe("admin");
    expect(peranLokalDariRoles(["guru"])).toBe("guru");
    expect(peranLokalDariRoles(["kepala_sekolah"])).toBe("guru");
    expect(peranLokalDariRoles(["murid"])).toBe("siswa");
    expect(peranLokalDariRoles(["ortu"])).toBe("siswa");
    expect(peranLokalDariRoles(["tu"])).toBeNull();
    expect(peranJit(["app_admin"])).toBe("admin");
    expect(peranJit(["admin"])).toBeNull(); // pending, bukan JIT
    expect(peranJit(["superadmin", "guru"])).toBe("guru");
    expect(peranJit(["ortu"])).toBe("siswa");
  });
  test("mode mandiri: env kosong tidak terintegrasi", () => {
    expect(isIntegrated(gezyLoginConfig({}))).toBe(false);
    expect(gezyLoginConfig({}).clientId).toBe("gezyraport");
  });
  test("keputusan tautan: konflik & nonaktif & pending", () => {
    const lokal = { id: 1, username: "x", role: "guru", aktif: 1, central_user_id: 999, central_status: "aktif", admin_dari_pusat: 0 };
    expect(decideSsoLink({ sub: "501", roles: ["guru"], linkedUser: null, usernameUser: lokal }).jenis).toBe("konflik");
    expect(decideSsoLink({ sub: "501", roles: ["admin"], linkedUser: null, usernameUser: null }).jenis).toBe("pending");
    expect(decideSsoLink({ sub: "501", roles: ["guru"], linkedUser: { ...lokal, central_user_id: 501, aktif: 0 }, usernameUser: null }).jenis).toBe("nonaktif");
  });
  test("gerbang autosync + jadwal harian 01.00 WIB", () => {
    expect(keputusanCekOtomatis({ dimatikan: true, mode: "otomatis", terkonfigurasi: true, gerbangLolos: true })).toBe("dimatikan");
    expect(keputusanCekOtomatis({ dimatikan: false, mode: "manual", terkonfigurasi: true, gerbangLolos: true })).toBe("manual");
    expect(keputusanCekOtomatis({ dimatikan: false, mode: "otomatis", terkonfigurasi: false, gerbangLolos: true })).toBe("menunggu-konfigurasi");
    expect(keputusanCekOtomatis({ dimatikan: false, mode: "otomatis", terkonfigurasi: true, gerbangLolos: false })).toBe("menunggu-gerbang");
    expect(keputusanCekOtomatis({ dimatikan: false, mode: "otomatis", terkonfigurasi: true, gerbangLolos: true })).toBe("jalan");
    const h = jadwalHarianBerikutnya(new Date("2026-12-20T10:00:00Z")); // 17.00 WIB
    expect(h.toISOString()).toBe("2026-12-20T18:00:00.000Z"); // 01.00 WIB besok
  });
});

describe("sinkronisasi Directory", () => {
  test("simulasi tidak menulis; terapkan: pencocokan, Baris Gagal, flag lokal utuh, ortu 2 anak", async () => {
    const db = dbBaru("sync1.db");
    // Data lokal lama: guru username bukan NIP, BK+staf+jabatan, wali, ampuhan
    const hash = await Bun.password.hash("x");
    db.query("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'budi.lokal', ?, 'guru')").run(hash);
    db.query("INSERT INTO guru (id, user_id, nama, nip, is_bk, is_staf, jabatan) VALUES (1, 1, 'Budi Lokal', '19800101', 1, 1, 'Waka Kurikulum')").run();
    db.query("INSERT INTO kelas (id, nama, tingkat, wali_guru_id) VALUES (1, '7.1', '7', 1)").run();
    db.query("INSERT INTO mapel (id, nama, kode, urutan, aktif) VALUES (1, 'Matematika', 'MTK', 1, 1)").run();
    db.query("INSERT INTO guru_mapel (guru_id, mapel_id, kelas_id) VALUES (1, 1, 1)").run();
    db.query("INSERT INTO bk_kelas (guru_id, kelas_id) VALUES (1, 1)").run();
    db.query("INSERT INTO rentang_nilai (mapel_id, guru_id, label, min_nilai, max_nilai) VALUES (1, 1, 'Baik', 80, 89)").run();
    db.query("INSERT INTO siswa (id, nis, nama, kelas_id, agama) VALUES (1, '111', 'Ahmad Lokal', 1, 'Islam')").run();

    const pusat = pusatAwal();
    const fetchFn = mockFetch(pusat);

    const sim = await jalankanSinkronisasi(db, { mode: "simulasi", cfg: CFG, fetchFn });
    expect(sim.jumlah_gagal).toBe(1); // murid tanpa NIS
    expect(sim.baris_gagal[0]!.pesan).toContain("belum punya NIS");
    expect((db.query("SELECT COUNT(*) c FROM users WHERE central_user_id IS NOT NULL").get() as any).c).toBe(0);
    expect(syncState(db).gerbang_lolos).toBe(false);

    // Gerbang autosync sebelum manual bersih: menunggu, tidak menerapkan
    const cekAwal = await cekSinkronisasiOtomatis(() => db, "berkala", false, CFG, fetchFn);
    expect(cekAwal.keputusan).toBe("menunggu-gerbang");

    const lap = await jalankanSinkronisasi(db, { mode: "terapkan", cfg: CFG, fetchFn });
    expect(lap.status).toBe("sebagian");
    expect(lap.jumlah_gagal).toBe(1);
    // Versi tidak maju + gerbang belum lolos karena Baris Gagal
    expect(syncState(db).last_event_id).toBe(0);
    expect(syncState(db).gerbang_lolos).toBe(false);

    // Guru cocok via NIP ke akun lokal lama; flag/wali/ampuhan/rentang utuh
    const guru = db.query("SELECT * FROM guru WHERE id = 1").get() as any;
    expect(guru.central_user_id).toBe(501);
    expect(guru.nama).toBe("Budi Pusat");
    expect(guru.is_bk).toBe(1);
    expect(guru.is_staf).toBe(1);
    expect(guru.jabatan).toBe("Waka Kurikulum");
    expect((db.query("SELECT wali_guru_id FROM kelas WHERE id = 1").get() as any).wali_guru_id).toBe(1);
    expect((db.query("SELECT COUNT(*) c FROM guru_mapel").get() as any).c).toBe(1);
    expect((db.query("SELECT COUNT(*) c FROM rentang_nilai").get() as any).c).toBe(1);
    // Kelas cocok via kode/nama, periode selaras, kop utuh
    const kelas = db.query("SELECT * FROM kelas WHERE id = 1").get() as any;
    expect(kelas.central_class_id).toBe(100);
    expect(kelas.kode).toBe("7.1");
    const desain = db.query("SELECT * FROM desain_raport WHERE id = 1").get() as any;
    expect(desain.semester_aktif).toBe("Genap");
    expect(desain.kop_path).toBe("/uploads/kop.png");
    expect(desain.nama_sekolah).toBe("SMP Lokal");
    // app_admin non-mengajar + guru tanpa ampuhan dari /staff; TU dilewati
    const appAdmin = db.query("SELECT * FROM users WHERE username = 'appadmin1'").get() as any;
    expect(appAdmin.role).toBe("admin");
    expect(appAdmin.admin_dari_pusat).toBe(1);
    expect(db.query("SELECT * FROM users WHERE username = 'guru504'").get()).toBeTruthy();
    expect(db.query("SELECT * FROM users WHERE username = 'tu505'").get()).toBeNull();
    // Murid cocok NIS, agama lokal utuh; ortu tertaut 2 anak
    const ahmad = db.query("SELECT * FROM siswa WHERE id = 1").get() as any;
    expect(ahmad.central_user_id).toBe(601);
    expect(ahmad.agama).toBe("Islam");
    const ortu = db.query("SELECT * FROM users WHERE username = 'ortu701'").get() as any;
    expect(ortu.role).toBe("siswa");
    expect(siswaTertaut(db, ortu.id).map((s) => s.nama).sort()).toEqual(["Ahmad", "Siti"]);
    // BK murni/wali: kelas binaan mencakup bk_kelas + wali
    expect(guruBolehLihatKelas(db, 1, 1)).toBe(true);

    // Perbaiki NIS di pusat -> terapkan bersih -> gerbang lolos, versi maju
    PROFIL["603"]!.identities = [{ type: "NIS", value: "113" }];
    const lap2 = await jalankanSinkronisasi(db, { mode: "terapkan", cfg: CFG, fetchFn });
    expect(lap2.jumlah_gagal).toBe(0);
    expect(syncState(db).gerbang_lolos).toBe(true);
    expect(syncState(db).last_event_id).toBe(5);
    PROFIL["603"]!.identities = [];

    // Naik/turun app_admin: Budi diberi app_admin lalu dicabut
    pusat.staff[0]!.roles = ["guru", "app_admin", "admin"];
    pusat.version = 6;
    await jalankanSinkronisasi(db, { mode: "terapkan", cfg: CFG, fetchFn });
    expect((db.query("SELECT role FROM users WHERE id = 1").get() as any).role).toBe("admin");
    pusat.staff[0]!.roles = ["guru"];
    pusat.version = 7;
    const turun = await jalankanSinkronisasi(db, { mode: "terapkan", cfg: CFG, fetchFn });
    expect((db.query("SELECT role FROM users WHERE id = 1").get() as any).role).toBe("guru");
    expect(turun.detail.guru_turun_admin.length).toBe(1);
    db.close();
  });

  test("saklar kelola lokal dari cache pusat", () => {
    const db = dbBaru("saklar.db");
    expect(kelolaMasterLokalAktif(db, CFG)).toBe(true); // belum tahu = Aktif
    terapkanSekolahPusat(db, { name: "SMP Contoh", footer_text: "© X", local_master_management: false });
    expect(kelolaMasterLokalAktif(db, CFG)).toBe(false);
    expect(kelolaMasterLokalAktif(db, { ...CFG, baseUrl: "" })).toBe(true); // mandiri selalu aktif
    db.close();
  });
});

// ---------- Server HTTP: mandiri + terintegrasi ----------
const portAcak = () => 19000 + Math.floor(Math.random() * 2000);

async function tungguServer(port: number) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/footer`);
      if (r.ok) return;
    } catch { /* belum siap */ }
    await Bun.sleep(200);
  }
  throw new Error("server uji tidak kunjung siap");
}

function jalankanServer(env: Record<string, string>) {
  const proc = Bun.spawn(["bun", "server.ts"], {
    cwd: join(import.meta.dir, ".."),
    env: { ...process.env, ...env },
    stdout: "ignore", stderr: "ignore",
  });
  return proc;
}

async function seedDasar(jalurDb: string) {
  const db = bukaDb(jalurDb);
  const hashAdmin = await Bun.password.hash("admin123");
  const hashGuru = await Bun.password.hash("guru123");
  const hashSiswa = await Bun.password.hash("111");
  db.query("INSERT INTO desain_raport (id, nama_sekolah, semester_aktif, tahun_ajaran_aktif) VALUES (1, 'SMP Lokal', 'Ganjil', '2026/2027')").run();
  db.query("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'admin', ?, 'admin')").run(hashAdmin);
  db.query("INSERT INTO users (id, username, password_hash, role) VALUES (2, 'bk.murni', ?, 'guru')").run(hashGuru);
  db.query("INSERT INTO users (id, username, password_hash, role) VALUES (3, 'wali.saja', ?, 'guru')").run(hashGuru);
  db.query("INSERT INTO users (id, username, password_hash, role) VALUES (4, '111', ?, 'siswa')").run(hashSiswa);
  db.query("INSERT INTO guru (id, user_id, nama, is_bk, jabatan) VALUES (1, 2, 'BK Murni', 1, 'Guru BK')").run();
  db.query("INSERT INTO guru (id, user_id, nama) VALUES (2, 3, 'Wali Saja')").run();
  db.query("INSERT INTO kelas (id, nama, tingkat, wali_guru_id) VALUES (1, '7.1', '7', 2)").run();
  db.query("INSERT INTO bk_kelas (guru_id, kelas_id) VALUES (1, 1)").run();
  db.query("INSERT INTO mapel (id, nama, kode, urutan, aktif) VALUES (1, 'Matematika', 'MTK', 1, 1)").run();
  db.query("INSERT INTO siswa (id, user_id, nis, nama, kelas_id) VALUES (1, 4, '111', 'Ahmad', 1)").run();
  db.query("INSERT INTO nilai (siswa_id, mapel_id, tahun_ajaran, semester, nilai_angka) VALUES (1, 1, '2026/2027', 'Ganjil', 88)").run();
  db.close();
}

async function login(port: number, username: string, password: string) {
  const r = await fetch(`http://127.0.0.1:${port}/api/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const cookie = r.headers.get("set-cookie")?.split(";")[0] ?? "";
  return { status: r.status, cookie, data: await r.json().catch(() => null) };
}

describe("server mode mandiri (env kosong = perilaku lama)", () => {
  const port = portAcak();
  let proc: ReturnType<typeof jalankanServer>;
  beforeAll(async () => {
    await seedDasar(join(dirUji, "mandiri.db"));
    proc = jalankanServer({
      PORT: String(port), GEZYRAPORT_DB_PATH: join(dirUji, "mandiri.db"),
      GEZYLOGIN_BASE_URL: "", GEZYLOGIN_CLIENT_SECRET: "",
    });
    await tungguServer(port);
  });
  afterAll(() => proc.kill());

  test("footer versi + SSO tidak ditawarkan", async () => {
    const f = await (await fetch(`http://127.0.0.1:${port}/api/footer`)).json();
    expect(f.versi).toBe("1.2.0");
    expect(f.sso_aktif).toBe(false);
    expect(f.nama_sekolah).toBe("SMP Lokal");
    const sso = await fetch(`http://127.0.0.1:${port}/auth/sso/start`);
    expect(sso.status).toBe(404);
    const fav = await fetch(`http://127.0.0.1:${port}/favicon.svg`);
    expect(fav.status).toBe(200);
    expect(fav.headers.get("content-type")).toContain("image/svg+xml");
    expect(await fav.text()).toContain('fill="#e11d48"');
  });

  test("login lokal + CRUD master + raport BK murni & wali non-mengajar", async () => {
    const admin = await login(port, "admin", "admin123");
    expect(admin.status).toBe(200);
    const buat = await fetch(`http://127.0.0.1:${port}/api/admin/kelas`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({ nama: "7.2", tingkat: "7" }),
    });
    expect(buat.status).toBe(200);
    for (const u of ["bk.murni", "wali.saja"]) {
      const g = await login(port, u, "guru123");
      const r = await fetch(`http://127.0.0.1:${port}/api/raport?siswa_id=1`, { headers: { Cookie: g.cookie } });
      expect(r.status).toBe(200);
      const data = await r.json();
      expect(data.identitas.nama).toBe("Ahmad");
    }
    const siswa = await login(port, "111", "111");
    const r = await fetch(`http://127.0.0.1:${port}/api/raport`, { headers: { Cookie: siswa.cookie } });
    expect(r.status).toBe(200);
  });
});

describe("server terintegrasi: SSO JIT tiap peran + saklar + backup", () => {
  const port = portAcak();
  let proc: ReturnType<typeof jalankanServer>;
  let pusatServer: ReturnType<typeof Bun.serve>;
  let userinfo: any = null;
  const jalurDb = join(dirUji, "terintegrasi.db");

  beforeAll(async () => {
    await seedDasar(jalurDb);
    pusatServer = Bun.serve({
      port: 0,
      fetch(req) {
        const u = new URL(req.url);
        const json = (d: any, s = 200) => Response.json(d, { status: s });
        if (u.pathname === "/oauth/token") return json({ access_token: "tok", expires_in: 900 });
        if (u.pathname === "/oauth/userinfo") return json(userinfo);
        const pr = u.pathname.match(/^\/api\/directory\/users\/(\d+)$/);
        if (pr) { const p = PROFIL[pr[1]!]; return p ? json({ user: p }) : json({ error: "x" }, 404); }
        const apps = u.pathname.match(/^\/api\/directory\/users\/(\d+)\/apps$/);
        if (apps) return json({ apps: [
          { client_id: "gezyraport", name: "GezyRaport", href: `http://127.0.0.1:${port}/`, sso_ready: true },
          { client_id: "gezycbt", name: "GezyCBT", href: "https://cbt.contoh.sch.id/", sso_ready: true },
        ], school: { name: "SMP Contoh", footer_text: "© SMP Contoh", local_master_management: true } });
        if (u.pathname === "/api/directory/school")
          return json({ name: "SMP Contoh", footer_text: "© SMP Contoh", local_master_management: true });
        return json({ error: "tidak dikenal" }, 404);
      },
    });
    proc = jalankanServer({
      PORT: String(port), GEZYRAPORT_DB_PATH: jalurDb,
      GEZYLOGIN_BASE_URL: `http://127.0.0.1:${pusatServer.port}`,
      GEZYLOGIN_CLIENT_ID: "gezyraport", GEZYLOGIN_CLIENT_SECRET: "secret-uji",
      GEZYLOGIN_REDIRECT_URI: `http://127.0.0.1:${port}/auth/callback`,
      GEZYLOGIN_AUTO_SYNC: "0",
    });
    await tungguServer(port);
  });
  afterAll(() => { proc.kill(); pusatServer.stop(true); });

  async function ssoMasuk(info: any) {
    userinfo = info;
    const mulai = await fetch(`http://127.0.0.1:${port}/auth/sso/start`, { redirect: "manual" });
    expect(mulai.status).toBe(302);
    const lokasi = new URL(mulai.headers.get("location")!);
    expect(lokasi.pathname).toBe("/oauth/authorize");
    expect(lokasi.searchParams.get("code_challenge_method")).toBe("S256");
    const state = lokasi.searchParams.get("state");
    const cookies = (mulai.headers.get("set-cookie") ?? "")
      .split(/,(?=[^;]+?=)/).map((x) => x.split(";")[0]).join("; ");
    const cb = await fetch(
      `http://127.0.0.1:${port}/auth/callback?code=abc&state=${state}`,
      { redirect: "manual", headers: { Cookie: cookies } },
    );
    const sesi = ((cb.headers.get("set-cookie") ?? "").match(/sesi=[^;,]+/) ?? [""])[0];
    return { status: cb.status, cookie: sesi, body: await cb.text() };
  }

  test("JIT guru, app_admin, murid, ortu melihat anaknya; admin murni pending", async () => {
    const guru = await ssoMasuk({ sub: 501, username: "19800101", name: "Budi Pusat", roles: ["guru"] });
    expect(guru.status).toBe(302);
    let me = await (await fetch(`http://127.0.0.1:${port}/api/me`, { headers: { Cookie: guru.cookie } })).json();
    expect(me.user.role).toBe("guru");
    expect(me.user.guru_nama).toBe("Budi Pusat");

    const appAdmin = await ssoMasuk({ sub: 503, username: "appadmin1", name: "App Admin", roles: ["app_admin", "admin"] });
    me = await (await fetch(`http://127.0.0.1:${port}/api/me`, { headers: { Cookie: appAdmin.cookie } })).json();
    expect(me.user.role).toBe("admin");

    const murid = await ssoMasuk({ sub: 601, username: "111", name: "Ahmad", roles: ["murid"] });
    expect(murid.status).toBe(302);
    me = await (await fetch(`http://127.0.0.1:${port}/api/me`, { headers: { Cookie: murid.cookie } })).json();
    expect(me.user.role).toBe("siswa");
    expect(me.user.siswa_tertaut.map((s: any) => s.nama)).toEqual(["Ahmad"]);

    // Ortu JIT: children[] profil Directory -> tertaut anaknya
    const db = bukaDb(jalurDb);
    db.query("INSERT OR IGNORE INTO siswa (nis, nama, kelas_id, central_user_id) VALUES ('112', 'Siti', 1, 602)").run();
    db.query("UPDATE siswa SET central_user_id = 601 WHERE nis = '111'").run();
    db.close();
    const ortu = await ssoMasuk({ sub: 701, username: "ortu701", name: "Ortu Ahmad Siti", roles: ["ortu"] });
    expect(ortu.status).toBe(302);
    me = await (await fetch(`http://127.0.0.1:${port}/api/me`, { headers: { Cookie: ortu.cookie } })).json();
    expect(me.user.siswa_tertaut.map((s: any) => s.nama).sort()).toEqual(["Ahmad", "Siti"]);
    const siti = me.user.siswa_tertaut.find((s: any) => s.nama === "Siti");
    const raport = await fetch(`http://127.0.0.1:${port}/api/raport?siswa_id=${siti.id}`, { headers: { Cookie: ortu.cookie } });
    expect(raport.status).toBe(200);
    // Anak orang lain ditolak
    const db2 = bukaDb(jalurDb);
    const info: any = db2.query("INSERT INTO siswa (nis, nama, kelas_id) VALUES ('999', 'Anak Lain', 1)").run();
    db2.close();
    const tolak = await fetch(`http://127.0.0.1:${port}/api/raport?siswa_id=${info.lastInsertRowid}`, { headers: { Cookie: ortu.cookie } });
    expect(tolak.status).toBe(403);

    const adminMurni = await ssoMasuk({ sub: 801, username: "super1", name: "Super Admin", roles: ["superadmin"] });
    expect(adminMurni.status).toBe(403);
    expect(adminMurni.body).toContain("Menunggu penautan admin");
  });

  test("nama/footer pusat + pengalih aplikasi", async () => {
    const admin = await login(port, "admin", "admin123");
    // Picu cache sekolah pusat lewat pengalih (apps memuat school)
    const guru = await ssoMasuk({ sub: 501, username: "19800101", name: "Budi Pusat", roles: ["guru"] });
    const apps = await (await fetch(`http://127.0.0.1:${port}/api/aplikasi`, { headers: { Cookie: guru.cookie } })).json();
    expect(apps.terintegrasi).toBe(true);
    expect(apps.apps.map((a: any) => a.nama)).toContain("GezyCBT");
    const f = await (await fetch(`http://127.0.0.1:${port}/api/footer`)).json();
    expect(f.sso_aktif).toBe(true);
    expect(f.nama_sekolah).toBe("SMP Contoh");
    expect(f.footer_baris1).toBe("© SMP Contoh");
    expect(f.footer_baris2).toContain("SMP Contoh");
    void admin;
  });

  test("saklar Baca-saja: mutasi master 403, reset sandi + nonaktifkan boleh", async () => {
    const db = bukaDb(jalurDb);
    terapkanSekolahPusat(db, { name: "SMP Contoh", footer_text: "© SMP Contoh", local_master_management: false });
    db.close();
    const admin = await login(port, "admin", "admin123");
    const buat = await fetch(`http://127.0.0.1:${port}/api/admin/kelas`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({ nama: "8.1", tingkat: "8" }),
    });
    expect(buat.status).toBe(403);
    const reset = await fetch(`http://127.0.0.1:${port}/api/admin/users/2`, {
      method: "PUT", headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({ password: "baru12345" }),
    });
    expect(reset.status).toBe(200);
    const flag = await fetch(`http://127.0.0.1:${port}/api/admin/guru/1`, {
      method: "PUT", headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({ is_bk: 1, is_staf: 1, jabatan: "Guru BK" }),
    });
    expect(flag.status).toBe(200);
    // Hapus siswa tertaut pusat = nonaktifkan, nilai utuh
    const db3 = bukaDb(jalurDb);
    const siti = db3.query("SELECT id FROM siswa WHERE nis = '112'").get() as any;
    db3.close();
    const hapus = await fetch(`http://127.0.0.1:${port}/api/admin/siswa/${siti.id}`, {
      method: "DELETE", headers: { Cookie: admin.cookie },
    });
    expect(hapus.status).toBe(200);
    expect((await hapus.json()).nonaktif).toBe(true);
    const db4 = bukaDb(jalurDb);
    expect((db4.query("SELECT aktif FROM siswa WHERE id = ?").get(siti.id) as any).aktif).toBe(0);
    // Kembalikan saklar Aktif untuk tes backup
    terapkanSekolahPusat(db4, { name: "SMP Contoh", footer_text: "© SMP Contoh", local_master_management: true });
    db4.query("UPDATE siswa SET aktif = 1 WHERE id = ?").run(siti.id);
    db4.close();
  });

  test("backup-restore: tautan pusat + jabatan + status sinkronisasi utuh", async () => {
    const admin = await login(port, "admin", "admin123");
    const unduh = await fetch(`http://127.0.0.1:${port}/api/admin/backup`, { headers: { Cookie: admin.cookie } });
    expect(unduh.status).toBe(200);
    const backup = await unduh.json();
    expect(backup.bagian.pengguna.guru.find((g: any) => g.id === 1).jabatan).toBe("Guru BK");
    expect(backup.bagian.sinkronisasi.siswa_links.length).toBeGreaterThan(0);
    expect(backup.bagian.siswa.find((s: any) => s.nis === "111").central_user_id).toBe(601);
    // Rusak tautan + jabatan, lalu restore
    const db = bukaDb(jalurDb);
    db.query("UPDATE guru SET jabatan = NULL WHERE id = 1").run();
    db.query("DELETE FROM siswa_links").run();
    db.query("UPDATE siswa SET central_user_id = NULL").run();
    db.close();
    const restore = await fetch(`http://127.0.0.1:${port}/api/admin/backup/restore`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify(backup),
    });
    expect(restore.status).toBe(200);
    const db2 = bukaDb(jalurDb);
    expect((db2.query("SELECT jabatan FROM guru WHERE id = 1").get() as any).jabatan).toBe("Guru BK");
    expect((db2.query("SELECT COUNT(*) c FROM siswa_links").get() as any).c).toBeGreaterThan(0);
    expect((db2.query("SELECT central_user_id FROM siswa WHERE nis = '111'").get() as any).central_user_id).toBe(601);
    db2.close();
  });
});
