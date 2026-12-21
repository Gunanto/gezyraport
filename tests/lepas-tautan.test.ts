// Lepas tautan SSO (1.1.2, pola GezyDafnil 1.1.3/1.1.4): Baris Gagal
// sinkronisasi "sudah tertaut ke akun GezyLogin lain" harus bisa
// dibetulkan admin dari menu Pengguna — endpoint admin-only, tombol
// konfirmasi dua langkah yang klik keduanya benar-benar bisa ditekan,
// tetap boleh saat master baca-saja, dan pesan bentrok menyebut baris
// lokal persisnya. Semua DB sementara; data/raport.db tidak disentuh.
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dirUji = mkdtempSync(join(tmpdir(), "gezyraport-lepas-"));
process.env.GEZYRAPORT_DB_PATH = join(dirUji, "utama.db");

const { bukaDb } = await import("../db");
const { applySnapshot, pesanBentrokTautanGuru, terapkanSekolahPusat } =
  await import("../lib/gezylogin");

const root = join(import.meta.dir, "..");
const usersHtml = readFileSync(join(root, "public", "users.html"), "utf8");

function snapshot(staff: any[], students: any[] = []): any {
  return {
    period: { id: 10, academic_year: "2026/2027", semester: "Genap", school: "SMP Contoh" },
    classes: [], subjects: new Map(), staff, assignments: [], students,
    events: [], lastEventId: 0, version: 5, school: null,
    staffFetchOk: true, fetchErrors: [], catatan: [],
  };
}

function dbBentrok(nama: string) {
  const db = bukaDb(join(dirUji, nama));
  db.query("INSERT INTO desain_raport (id, nama_sekolah, semester_aktif, tahun_ajaran_aktif) VALUES (1, 'SMP Lokal', 'Ganjil', '2026/2027')").run();
  // Baris lokal tertaut akun pusat lain (#999), username bukan NIP.
  db.query("INSERT INTO users (id, username, password_hash, role, central_user_id, central_status) VALUES (1, 'gunanto.lokal', 'x', 'guru', 999, 'aktif')").run();
  db.query("INSERT INTO guru (id, user_id, nama, nip, central_user_id, central_status) VALUES (1, 1, 'Gunanto Lokal', '197510102006041007', 999, 'aktif')").run();
  return db;
}

describe("pesan Baris Gagal bentrok tautan", () => {
  test("pesanBentrokTautanGuru menyebut baris lokal + pemegang + jalur", () => {
    const pesan = pesanBentrokTautanGuru(
      { name: "Gunanto Pusat", username: "pakgun", nip: "197510102006041007" },
      { username: "gunanto.lokal", central_user_id: 999 },
      "Gunanto Lokal",
      "NIP pusat 197510102006041007",
    );
    expect(pesan).toContain('baris lokal username "gunanto.lokal"');
    expect(pesan).toContain("nama guru lokal Gunanto Lokal");
    expect(pesan).toContain("akun pusat #999");
    expect(pesan).toContain("cocok lewat NIP pusat 197510102006041007");
    expect(pesan).toContain("Lepas tautan");
  });

  test("Simulasi dan Terapkan: bentrok lewat NIP, baris lokal persis, tidak diubah", () => {
    const staff = [{
      sub: "501", name: "Gunanto Pusat", username: "pakgun",
      nip: "197510102006041007", roles: ["guru"], status: "aktif",
    }];
    for (const simulasi of [true, false]) {
      const db = dbBentrok(`bentrok-nip-${simulasi}.db`);
      const hasil = applySnapshot(db, snapshot(staff), { simulasi, hashBaru: "x" });
      expect(hasil.barisGagal.length).toBe(1);
      const pesan = hasil.barisGagal[0]!.pesan;
      expect(pesan).toContain('baris lokal username "gunanto.lokal"');
      expect(pesan).toContain("nama guru lokal Gunanto Lokal");
      expect(pesan).toContain("akun pusat #999");
      expect(pesan).toContain("cocok lewat NIP pusat 197510102006041007");
      // Baris bentrok tidak diubah, baik simulasi maupun terapkan.
      const u = db.query("SELECT central_user_id FROM users WHERE id = 1").get() as any;
      expect(u.central_user_id).toBe(999);
      db.close();
    }
  });

  test("bentrok lewat username menyebut jalur username pusat", () => {
    const db = dbBentrok("bentrok-username.db");
    const hasil = applySnapshot(db, snapshot([{
      sub: "501", name: "Gunanto Pusat", username: "gunanto.lokal",
      nip: null, roles: ["guru"], status: "aktif",
    }]), { simulasi: true, hashBaru: "x" });
    expect(hasil.barisGagal.length).toBe(1);
    expect(hasil.barisGagal[0]!.pesan).toContain("cocok lewat username pusat gunanto.lokal");
    expect(hasil.barisGagal[0]!.pesan).toContain("akun pusat #999");
    db.close();
  });

  test("bentrok NIS murid menyebut baris siswa + username pemegang", () => {
    const db = bukaDb(join(dirUji, "bentrok-nis.db"));
    db.query("INSERT INTO desain_raport (id, nama_sekolah, semester_aktif, tahun_ajaran_aktif) VALUES (1, 'SMP Lokal', 'Ganjil', '2026/2027')").run();
    db.query("INSERT INTO users (id, username, password_hash, role, central_user_id, central_status) VALUES (1, 'ahmad.lama', 'x', 'siswa', 999, 'aktif')").run();
    db.query("INSERT INTO siswa (id, nis, nama, central_user_id, central_status) VALUES (1, '111', 'Ahmad Lokal', 999, 'aktif')").run();
    const hasil = applySnapshot(db, snapshot([], [{
      sub: "601", name: "Ahmad Pusat", username: "111", nis: "111",
      status: "aktif", class_id: 100, class_code: "7.1",
      enrolmen_aktif: true, enrollment_id: 1, parents: [], profil_ok: true,
    }]), { simulasi: false, hashBaru: "x" });
    expect(hasil.barisGagal.length).toBe(1);
    const pesan = hasil.barisGagal[0]!.pesan;
    expect(pesan).toContain('baris lokal siswa "Ahmad Lokal" (NIS 111)');
    expect(pesan).toContain("akun pusat #999");
    expect(pesan).toContain('username lokal "ahmad.lama"');
    expect(pesan).toContain("cocok lewat NIS pusat 111");
    expect(pesan).toContain("Lepas tautan");
    db.close();
  });
});

describe("tombol Lepas tautan di daftar Pengguna", () => {
  test("hanya tampil untuk pengguna tertaut pusat, akun pusat ditampilkan", () => {
    expect(usersHtml).toContain("akun pusat #${u.central_user_id}");
    expect(usersHtml).toContain("u.central_user_id ? `<button");
    expect(usersHtml).toContain("Lepas tautan</button>");
  });

  test("konfirmasi dua langkah: klik pertama mempersenjatai, klik kedua melepas", async () => {
    const m = usersHtml.match(/async function lepasTautan[\s\S]*?\n}\n/);
    expect(m).not.toBeNull();
    const panggilan: string[] = [];
    const api = async (url: string) => {
      panggilan.push(url);
      return { ok: true, data: { pesan: "dilepas" } };
    };
    const showMsg = () => {};
    const muatUser = () => {};
    const fn = new Function(
      "api", "showMsg", "muatUser",
      `${m![0]}; return lepasTautan;`,
    )(api, showMsg, muatUser);
    const btn: any = {
      dataset: {},
      textContent: "Lepas tautan",
      disabled: false,
      isConnected: true,
      classList: { add() {}, remove() {} },
    };
    await fn(7, "gunanto.lokal", btn);
    expect(panggilan).toEqual([]);
    expect(btn.disabled).toBe(false); // klik kedua harus bisa ditekan
    expect(btn.textContent).toContain("Klik lagi");
    await fn(7, "gunanto.lokal", btn);
    expect(panggilan).toEqual(["/api/admin/users/7/lepas-tautan"]);
  });
});

// ---------- Server HTTP: endpoint + saklar baca-saja ----------
const port = 19000 + Math.floor(Math.random() * 2000);
const jalurDb = join(dirUji, "server.db");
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

async function login(username: string, password: string) {
  const r = await fetch(`http://127.0.0.1:${port}/api/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  return { status: r.status, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}

describe("endpoint lepas tautan (HTTP, master baca-saja)", () => {
  beforeAll(async () => {
    const db = bukaDb(jalurDb);
    const hashAdmin = await Bun.password.hash("admin123");
    const hashGuru = await Bun.password.hash("guru123");
    db.query("INSERT INTO desain_raport (id, nama_sekolah, semester_aktif, tahun_ajaran_aktif) VALUES (1, 'SMP Lokal', 'Ganjil', '2026/2027')").run();
    db.query("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'admin', ?, 'admin')").run(hashAdmin);
    // Guru tertaut akun pusat lain + sesi aktif.
    db.query("INSERT INTO users (id, username, password_hash, role, central_user_id, central_status, central_roles, admin_dari_pusat) VALUES (2, 'gunanto.lokal', ?, 'admin', 999, 'aktif', '[\"app_admin\"]', 1)").run(hashGuru);
    db.query("INSERT INTO guru (id, user_id, nama, nip, central_user_id, central_status) VALUES (1, 2, 'Gunanto Lokal', '197510102006041007', 999, 'aktif')").run();
    db.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ('sesi-guru-uji', 2, ?)").run(Date.now() + 3600_000);
    // Murid tertaut + tautan turunan; ortu tertaut + tautan manual.
    db.query("INSERT INTO users (id, username, password_hash, role, central_user_id, central_status, central_roles) VALUES (3, '111', 'x', 'siswa', 777, 'aktif', '[\"murid\"]')").run();
    db.query("INSERT INTO users (id, username, password_hash, role, central_user_id, central_status, central_roles) VALUES (4, 'ortu.lama', 'x', 'siswa', 888, 'aktif', '[\"ortu\"]')").run();
    db.query("INSERT INTO siswa (id, nis, nama, central_user_id, central_status) VALUES (1, '111', 'Ahmad', 777, 'aktif')").run();
    db.query("INSERT INTO siswa (id, nis, nama) VALUES (2, '112', 'Siti')").run();
    db.query("INSERT INTO siswa_links (user_id, siswa_id, jenis) VALUES (3, 1, 'murid')").run();
    db.query("INSERT INTO siswa_links (user_id, siswa_id, jenis) VALUES (4, 1, 'ortu')").run();
    db.query("INSERT INTO siswa_links (user_id, siswa_id, jenis) VALUES (4, 2, 'manual')").run();
    // Pengguna lokal murni (tidak tertaut).
    db.query("INSERT INTO users (id, username, password_hash, role) VALUES (5, 'lokal.murni', 'x', 'guru')").run();
    // Master baca-saja dari pusat.
    terapkanSekolahPusat(db, { name: "SMP Contoh", footer_text: "© SMP Contoh", local_master_management: false });
    db.close();
    proc = Bun.spawn(["bun", "server.ts"], {
      cwd: root,
      env: {
        ...process.env, PORT: String(port), GEZYRAPORT_DB_PATH: jalurDb,
        GEZYLOGIN_BASE_URL: "http://127.0.0.1:9",
        GEZYLOGIN_CLIENT_ID: "gezyraport", GEZYLOGIN_CLIENT_SECRET: "secret-uji",
        GEZYLOGIN_REDIRECT_URI: `http://127.0.0.1:${port}/auth/callback`,
        GEZYLOGIN_AUTO_SYNC: "0",
      },
      stdout: "ignore", stderr: "ignore",
    });
    await tungguServer();
  });
  afterAll(() => proc.kill());

  test("daftar pengguna memuat akun pusat + status; mutasi master lain tetap 403", async () => {
    const admin = await login("admin", "admin123");
    expect(admin.status).toBe(200);
    const r = await fetch(`http://127.0.0.1:${port}/api/admin/users`, { headers: { Cookie: admin.cookie } });
    expect(r.status).toBe(200);
    const guru = (await r.json()).users.find((u: any) => u.id === 2);
    expect(guru.central_user_id).toBe(999);
    expect(guru.central_status).toBe("aktif");
    expect(guru.admin_dari_pusat).toBe(1);
    expect(guru.guru_nama).toBe("Gunanto Lokal");
    const buat = await fetch(`http://127.0.0.1:${port}/api/admin/kelas`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({ nama: "8.1", tingkat: "8" }),
    });
    expect(buat.status).toBe(403); // saklar baca-saja benar-benar aktif
  });

  test("admin-only: tanpa login 401, guru 403", async () => {
    const tanpa = await fetch(`http://127.0.0.1:${port}/api/admin/users/2/lepas-tautan`, { method: "POST", body: "{}" });
    expect(tanpa.status).toBe(401);
    // Sesi guru murni lokal (id 5) ditanam langsung.
    const db = bukaDb(jalurDb);
    db.query("INSERT OR IGNORE INTO sessions (id, user_id, expires_at) VALUES ('sesi-lokal-uji', 5, ?)").run(Date.now() + 3600_000);
    db.close();
    const tolak = await fetch(`http://127.0.0.1:${port}/api/admin/users/2/lepas-tautan`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: "sesi=sesi-lokal-uji" }, body: "{}",
    });
    expect(tolak.status).toBe(403);
  });

  test("tidak ditemukan 404, tak tertaut 409 jelas", async () => {
    const admin = await login("admin", "admin123");
    const h = { "Content-Type": "application/json", Cookie: admin.cookie };
    const tidakAda = await fetch(`http://127.0.0.1:${port}/api/admin/users/424242/lepas-tautan`, { method: "POST", headers: h, body: "{}" });
    expect(tidakAda.status).toBe(404);
    const takTertaut = await fetch(`http://127.0.0.1:${port}/api/admin/users/5/lepas-tautan`, { method: "POST", headers: h, body: "{}" });
    expect(takTertaut.status).toBe(409);
    expect((await takTertaut.json()).error).toContain("tidak tertaut ke GezyLogin");
  });

  test("lepas guru saat baca-saja: tautan akun+profil lepas, sesi cabut, log tercatat, peran utuh", async () => {
    const admin = await login("admin", "admin123");
    const r = await fetch(`http://127.0.0.1:${port}/api/admin/users/2/lepas-tautan`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: admin.cookie }, body: "{}",
    });
    expect(r.status).toBe(200);
    expect((await r.json()).pesan).toContain("gunanto.lokal");
    const db = bukaDb(jalurDb);
    const u = db.query("SELECT * FROM users WHERE id = 2").get() as any;
    expect(u.central_user_id).toBeNull();
    expect(u.central_status).toBeNull();
    expect(u.central_roles).toBeNull();
    expect(u.admin_dari_pusat).toBe(0);
    expect(u.role).toBe("admin"); // admin titipan menjadi admin lokal biasa
    const g = db.query("SELECT * FROM guru WHERE id = 1").get() as any;
    expect(g.central_user_id).toBeNull();
    expect(g.central_status).toBeNull();
    expect(g.nama).toBe("Gunanto Lokal"); // data lokal utuh
    expect(db.query("SELECT * FROM sessions WHERE user_id = 2").get()).toBeNull();
    const log = db.query("SELECT * FROM activity_log WHERE aksi = 'lepas_tautan_sso' ORDER BY id DESC LIMIT 1").get() as any;
    expect(log.detail).toContain("gunanto.lokal (akun pusat #999)");
    expect(log.username).toBe("admin");
    db.close();
    // Sesi lama benar-benar tidak berlaku lagi.
    const me = await fetch(`http://127.0.0.1:${port}/api/me`, { headers: { Cookie: "sesi=sesi-guru-uji" } });
    expect(me.status).toBe(401);
  });

  test("lepas murid membersihkan tautan siswa + link turunan; lepas ortu mempertahankan link manual + tautan anak", async () => {
    const admin = await login("admin", "admin123");
    const h = { "Content-Type": "application/json", Cookie: admin.cookie };
    const ortu = await fetch(`http://127.0.0.1:${port}/api/admin/users/4/lepas-tautan`, { method: "POST", headers: h, body: "{}" });
    expect(ortu.status).toBe(200);
    let db = bukaDb(jalurDb);
    expect((db.query("SELECT central_user_id FROM siswa WHERE id = 1").get() as any).central_user_id).toBe(777); // tautan anak bukan milik ortu
    expect(db.query("SELECT * FROM siswa_links WHERE user_id = 4 AND jenis = 'ortu'").get()).toBeNull();
    expect(db.query("SELECT * FROM siswa_links WHERE user_id = 4 AND jenis = 'manual'").get()).toBeTruthy();
    db.close();
    const murid = await fetch(`http://127.0.0.1:${port}/api/admin/users/3/lepas-tautan`, { method: "POST", headers: h, body: "{}" });
    expect(murid.status).toBe(200);
    db = bukaDb(jalurDb);
    expect((db.query("SELECT central_user_id FROM siswa WHERE id = 1").get() as any).central_user_id).toBeNull();
    expect(db.query("SELECT * FROM siswa_links WHERE user_id = 3").get()).toBeNull();
    db.close();
  });
});
