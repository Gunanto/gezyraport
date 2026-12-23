// GezyRaport — klien Directory + sinkronisasi + autosync GezyLogin
// (1.1.0), pola keluarga Gezy (GezyDafnil lib/gezylogin.ts +
// lib/sekolah.ts + lib/aplikasi.ts), disesuaikan SQLite dan peran
// admin/guru/siswa GezyRaport.
//
// Dua mode dalam satu repo:
//   * mode mandiri (bawaan): GEZYLOGIN_BASE_URL kosong — GezyRaport
//     jalan persis seperti sebelumnya: login
//     lokal, CRUD master lokal aktif, tombol SSO/menu sinkronisasi/
//     pengalih disembunyikan, nama/footer dari pengaturan lokal.
//   * mode terintegrasi: GEZYLOGIN_BASE_URL terisi (+ secret untuk
//     Directory) — SSO OIDC PKCE (src/sso.ts), data master dibaca
//     dari GezyLogin (Directory API, token client_credentials baca
//     saja) dan disimpan lokal, sinkronisasi manual + otomatis
//     (ketukan webhook, cek versi 15 menit, paksa 01.00 WIB),
//     saklar kelola lokal dari pusat, naik/turun app_admin
//     berlingkup, nama/footer pusat, pengalih aplikasi.
//
// Sinkronisasi SATU ARAH (pusat -> GezyRaport). Ketidakhadiran di
// pusat BUKAN penonaktifan akun: baris lokal yang belum ada di
// pusat dibiarkan. Hanya status nonaktif eksplisit / peristiwa
// user.deactivated / enrolmen tertutup yang menonaktifkan.
// Orang pusat berstatus nonaktif yang BELUM ada lokal dilewati
// (tidak ditambah, dicatat di catatan): murid/guru yang sudah
// keluar sekolah tidak boleh lahir sebagai baris baru di sini.
// Yang sudah ada lokal tetap ditandai nonaktif seperti biasa.
// Pusat hanya menyentuh kolom identitas. Flag BK/staf/jabatan,
// wali kelas, ampuhan, rentang nilai, nilai/catatan, dan desain
// kop TIDAK ditimpa sinkronisasi.
//
// Baris Gagal per baris: setiap baris master diterapkan dalam
// savepoint sendiri; baris bermasalah dicatat {entitas, kunci,
// pesan} dan baris lain tetap jalan. Simulasi menjalankan
// penerapan yang sama di dalam transaksi lalu rollback, jadi
// hitungan + Baris Gagal ramalannya persis hasil terapkan tanpa
// menulis apa pun. Ada Baris Gagal -> status 'sebagian', versi
// (last_event_id) TIDAK maju, gerbang autosync tidak lolos.
//
// Pencocokan awal: guru lewat central id -> NIP -> username
// (username guru lokal belum tentu NIP, jadi Simulasi menampilkan
// guru pusat yang belum tertaut untuk penautan manual dropdown
// nama SEBELUM Terapkan, supaya tidak lahir akun ganda dan
// ampuhan/nilai tidak terpisah). Murid lewat central id -> NIS
// (NIS kosong = Baris Gagal, NIS wajib di GezyRaport). Kelas lewat
// kode pusat -> nama. Guru tanpa ampuhan + app_admin non-mengajar
// + kepsek ditarik dari /staff; guru mengajar digabung /teachers.
// Ortu: akun siswa terpisah tertaut anaknya lewat parents[] profil
// murid (siswa_links jenis 'ortu').

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Database } from "bun:sqlite";
import {
  adminTitipanPusat,
  bolehTurunDariAdmin,
  gezyLoginConfig,
  isIntegrated,
  peranJit,
  peranSelarasTertaut,
  syncConfigured,
  type GezyLoginConfig,
} from "./sso";
import {
  ANTI_SPAM_MENUNGGU_MS,
  buatPayloadLaporanStatus,
  jadwalBerkalaBerikutnya,
  jadwalHarianBerikutnya,
  JEDA_CEK_AWAL_MS,
  keputusanCekOtomatis,
  parseVersiPusat,
  perluSinkron,
  sisaJedaSinkronMs,
  statusDariJumlahGagal,
  tandaTanganKetukanValid,
  type ModeSyncOtomatis,
  type StatusSyncOtomatis,
  type TriggerSyncOtomatis,
} from "./sync-otomatis";
import {
  FOTO_PUSAT_MAKS_BYTES,
  keputusanFotoPusat,
  tipeFotoDariBytes,
} from "./foto-pusat";

export type FetchFn = typeof fetch;

export interface BarisGagal {
  entitas: string;
  kunci: string;
  pesan: string;
}

export function verifyWebhookSignature(
  secret: string,
  body: string,
  signature: string,
): boolean {
  if (!secret || !signature) return false;
  const hex = signature.startsWith("sha256=")
    ? signature.slice("sha256=".length)
    : signature;
  const expected = createHmac("sha256", secret)
    .update(body, "utf-8")
    .digest("hex");
  if (hex.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(hex, "utf-8"), Buffer.from(expected, "utf-8"));
  } catch {
    return false;
  }
}

async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(concurrency, items.length)) },
    async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]!);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

// ---------- Klien Directory API ----------

export class GezyLoginClient {
  readonly cfg: GezyLoginConfig;
  private tokenCache: { token: string; expiresAt: number } | null = null;
  private fetchFn: FetchFn;

  constructor(cfg: GezyLoginConfig = gezyLoginConfig(), fetchFn: FetchFn = fetch) {
    this.cfg = cfg;
    this.fetchFn = fetchFn;
  }

  get integrated(): boolean {
    return isIntegrated(this.cfg);
  }

  async token(forceRefresh = false): Promise<string> {
    if (!this.integrated)
      throw new Error("Mode mandiri — GezyLogin tidak dikonfigurasi");
    if (!this.cfg.clientSecret)
      throw new Error(
        "Sinkronisasi belum dikonfigurasi: GEZYLOGIN_CLIENT_SECRET kosong. " +
          "Di Panel Admin GezyLogin > Klien Aplikasi > gezyraport, jadikan klien confidential " +
          "dan buat secret, salin ke .env GezyRaport, lalu restart layanan.",
      );
    if (
      !forceRefresh &&
      this.tokenCache &&
      this.tokenCache.expiresAt > Date.now() + 30_000
    ) {
      return this.tokenCache.token;
    }
    const res = await this.fetchFn(`${this.cfg.baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "client_credentials",
        client_id: this.cfg.clientId,
        client_secret: this.cfg.clientSecret,
        scope: "directory:read",
      }),
      signal: AbortSignal.timeout(8000),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      throw new Error(
        `GezyLogin menolak kredensial Directory (${res.status}): ${data.error ?? data.error_description ?? "client_id/secret tidak cocok atau klien bukan confidential"}`,
      );
    }
    this.tokenCache = {
      token: data.access_token,
      expiresAt:
        Date.now() + Math.max(60, Number(data.expires_in ?? 900) - 30) * 1000,
    };
    return this.tokenCache.token;
  }

  async get(path: string, retryOn401 = true): Promise<any> {
    const token = await this.token();
    const res = await this.fetchFn(`${this.cfg.baseUrl}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 401 && retryOn401) {
      const token2 = await this.token(true);
      const res2 = await this.fetchFn(`${this.cfg.baseUrl}${path}`, {
        headers: { Authorization: `Bearer ${token2}` },
        signal: AbortSignal.timeout(15000),
      });
      if (!res2.ok) throw new Error(`Directory API ${path} → ${res2.status}`);
      return res2.json();
    }
    if (!res.ok) throw new Error(`Directory API ${path} → ${res.status}`);
    return res.json();
  }

  async post(path: string, body: unknown): Promise<any> {
    const token = await this.token();
    const res = await this.fetchFn(`${this.cfg.baseUrl}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new Error(`Directory API ${path} → ${res.status} ${data.error ?? ""}`.trim());
    return data;
  }

  async userProfile(centralUserId: number): Promise<any> {
    const data = await this.get(`/api/directory/users/${centralUserId}`);
    return data.user ?? data;
  }

  /**
   * Berkas foto profil pusat (1.2.4, kontrak GezyLogin §7i):
   * GET /api/directory/users/:sub/photo, WebP maks 200 KB, token
   * klien confidential directory:read. 404 = belum berfoto (null);
   * status lain melempar supaya jadi Baris Gagal yang terlihat.
   */
  async fotoPusat(
    centralUserId: number,
  ): Promise<{ bytes: Uint8Array; updatedAt: string | null } | null> {
    const ambil = async (token: string) =>
      this.fetchFn(
        `${this.cfg.baseUrl}/api/directory/users/${centralUserId}/photo`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(15000),
        },
      );
    let res = await ambil(await this.token());
    if (res.status === 401) res = await ambil(await this.token(true));
    if (res.status === 404) return null;
    if (!res.ok)
      throw new Error(`Directory API foto pengguna ${centralUserId} → ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > FOTO_PUSAT_MAKS_BYTES)
      throw new Error(
        `Foto pusat pengguna ${centralUserId} melebihi ${FOTO_PUSAT_MAKS_BYTES} byte; tidak disimpan.`,
      );
    return { bytes, updatedAt: res.headers.get("x-photo-updated-at") };
  }

  async school(): Promise<any> {
    return this.get("/api/directory/school");
  }

  async version(): Promise<{ version: number; changedAt: string | null } | null> {
    return parseVersiPusat(await this.get("/api/directory/version"));
  }

  async reportSyncStatus(payload: unknown): Promise<void> {
    await this.post("/api/directory/sync-status", payload);
  }
}

// ---------- Bentuk data pusat ----------

export interface CentralClass {
  id: number;
  code: string;
  name: string;
  level: string;
  status: string;
  wali_sub: string | null;
}
export interface CentralStaff {
  sub: string;
  name: string;
  username: string;
  nip: string | null;
  roles: string[];
  status: string;
  has_photo?: boolean;
  photo_updated_at?: string | null;
}
export interface CentralAssignment {
  id: number;
  teacher_user_id: number;
  subject_id: number;
  class_id: number;
  period_id: number;
}
export interface CentralParent {
  sub: string;
  name: string;
  username: string;
  status: string;
  has_photo?: boolean;
  photo_updated_at?: string | null;
}
export interface CentralStudent {
  sub: string;
  name: string;
  username: string;
  nis: string | null;
  status: string;
  class_id: number;
  class_code: string;
  enrolmen_aktif: boolean;
  enrollment_id: number | null;
  parents: CentralParent[];
  /** Profil berhasil diambil (parents/status bisa dipercaya). */
  profil_ok: boolean;
  has_photo?: boolean;
  photo_updated_at?: string | null;
}
export interface CentralEvent {
  id: number;
  event: string;
  entity: string;
  entity_id: number | null;
}
export interface CentralSnapshot {
  period: { id: number; academic_year: string; semester: string; school: string } | null;
  classes: CentralClass[];
  subjects: Map<number, string>;
  staff: CentralStaff[];
  assignments: CentralAssignment[];
  students: CentralStudent[];
  events: CentralEvent[];
  lastEventId: number;
  version: number | null;
  school: unknown | null;
  staffFetchOk: boolean;
  fetchErrors: BarisGagal[];
  catatan: string[];
}

function teksAtauNull(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s === "" ? null : s;
}

/** Field foto Directory (1.2.4); undefined has_photo = pusat lama. */
function fieldFoto(s: any): { has_photo?: boolean; photo_updated_at?: string | null } {
  return {
    has_photo: typeof s?.has_photo === "boolean" ? s.has_photo : undefined,
    photo_updated_at:
      typeof s?.photo_updated_at === "string" ? s.photo_updated_at : null,
  };
}

/**
 * Ambil seluruh master pusat yang relevan untuk GezyRaport.
 * Kegagalan inti (periode/kelas/penugasan/enrolmen) melempar;
 * kegagalan /staff, /teachers, /subjects, /school, /version,
 * /changes, daftar siswa per kelas, dan profil murid/ortu menjadi
 * Baris Gagal/catatan supaya baris lain tetap jalan. Profil murid
 * aktif diambil semua (sumber parents[] untuk tautan ortu + NIS +
 * status); profil ortu diambil untuk statusnya.
 */
export async function fetchCentralSnapshot(
  client: GezyLoginClient,
  opts: { sinceEventId?: number } = {},
): Promise<CentralSnapshot> {
  const fetchErrors: BarisGagal[] = [];
  const catatan: string[] = [];
  const schoolParam = client.cfg.school
    ? `?school=${encodeURIComponent(client.cfg.school)}`
    : "";

  const periodData = await client.get(`/api/directory/periods/active${schoolParam}`);
  const period = periodData.period ?? null;
  if (!period) {
    throw new Error(
      "Tidak ada periode aktif di GezyLogin — isi dulu Data Master > Periode di Panel Admin GezyLogin.",
    );
  }
  const pid = `?period_id=${period.id}`;

  const [classesData, assignmentsData, enrollmentsData] = await Promise.all([
    client.get(`/api/directory/classes${pid}`),
    client.get(`/api/directory/teacher-assignments${pid}`),
    client.get(`/api/directory/student-enrollments${pid}`),
  ]);
  const classes: CentralClass[] = (classesData.classes ?? []).map((c: any) => ({
    id: c.id,
    code: String(c.code ?? c.name ?? c.id),
    name: String(c.name ?? c.code ?? c.id),
    level: String(c.level ?? String(c.code ?? "").split(".")[0] ?? ""),
    status: c.status ?? "aktif",
    wali_sub: c.wali ? String(c.wali.sub) : null,
  }));
  const assignments: CentralAssignment[] = assignmentsData.assignments ?? [];
  const enrollments: any[] = enrollmentsData.enrollments ?? [];

  const subjects = new Map<number, string>();
  try {
    const subjectsData = await client.get("/api/directory/subjects?active=0");
    for (const s of subjectsData.subjects ?? []) {
      subjects.set(Number(s.id), String(s.name ?? s.code ?? ""));
    }
  } catch (e: any) {
    catatan.push(
      `Daftar mapel pusat tidak bisa diambil (${e?.message ?? e}); label mapel pengampu mungkin kosong pada putaran ini.`,
    );
  }

  // Staf: /staff memuat guru tanpa ampuhan + app_admin berlingkup
  // GezyRaport (peran efektif admin) + kepsek + peran staf lain.
  // /teachers digabung supaya guru mengajar yang tidak ada di
  // /staff tetap tertarik.
  const staffBySub = new Map<string, CentralStaff>();
  let staffFetchOk = true;
  try {
    const staffData = await client.get(`/api/directory/staff${schoolParam}`);
    for (const s of staffData.staff ?? []) {
      staffBySub.set(String(s.sub), {
        sub: String(s.sub),
        name: s.name,
        username: s.username,
        nip: teksAtauNull(s.nip),
        roles: Array.isArray(s.roles) ? s.roles.map(String) : [],
        status: s.status ?? "aktif",
        ...fieldFoto(s),
      });
    }
  } catch (e: any) {
    staffFetchOk = false;
    fetchErrors.push({
      entitas: "guru",
      kunci: "staff",
      pesan: `Daftar staf pusat tidak bisa diambil (${e?.message ?? e}); guru tanpa ampuhan, app_admin non-mengajar, dan pengawas/kepsek mungkin belum tersinkron pada putaran ini.`,
    });
  }
  try {
    const teachersData = await client.get(`/api/directory/teachers${pid}`);
    for (const t of teachersData.teachers ?? []) {
      const sub = String(t.sub);
      if (!staffBySub.has(sub)) {
        staffBySub.set(sub, {
          sub,
          name: t.name,
          username: t.username,
          nip: teksAtauNull(t.nip),
          roles: ["guru"],
          status: t.status ?? "aktif",
          ...fieldFoto(t),
        });
      }
    }
  } catch (e: any) {
    catatan.push(
      `Daftar guru mengajar pusat tidak bisa diambil (${e?.message ?? e}); daftar staf tetap dipakai.`,
    );
  }
  const staff = [...staffBySub.values()];

  // Nama sekolah/footer/saklar: gagal = catatan, cache dipertahankan.
  let school: unknown | null = null;
  try {
    school = await client.school();
  } catch (e: any) {
    catatan.push(
      `Nama sekolah/footer/saklar pusat tidak bisa diambil (${e?.message ?? e}); nilai terakhir tersimpan tetap berlaku.`,
    );
  }

  // Versi direktori + umpan perubahan sejak penanda terakhir.
  let version: number | null = null;
  try {
    version = (await client.version())?.version ?? null;
  } catch {
    catatan.push("Versi direktori pusat tidak bisa dibaca; penanda event lokal yang dipakai.");
  }
  const since = Math.max(0, Math.trunc(opts.sinceEventId ?? 0));
  let events: CentralEvent[] = [];
  let lastEventId = since;
  try {
    const changes = await client.get(`/api/directory/changes?since=${since}`);
    events = (changes.events ?? []).map((e: any) => ({
      id: Number(e.id),
      event: String(e.event),
      entity: String(e.entity ?? ""),
      entity_id: e.entity_id == null ? null : Number(e.entity_id),
    }));
    // /changes membatasi 500 peristiwa: bila penuh, penanda hanya
    // maju sampai peristiwa terakhir yang benar-benar diproses.
    lastEventId =
      events.length >= 500
        ? events[events.length - 1]!.id
        : Math.max(since, Number(changes.last_event_id ?? since), version ?? 0);
  } catch (e: any) {
    fetchErrors.push({
      entitas: "peristiwa",
      kunci: "changes",
      pesan: `Umpan perubahan pusat tidak bisa diambil (${e?.message ?? e}); penonaktifan lewat peristiwa mungkin tertunda.`,
    });
  }

  // Murid: enrolmen aktif menentukan siapa + kelasnya; daftar per
  // kelas memberi NIS + username; profil memberi parents[] + status.
  const classById = new Map(classes.map((c) => [c.id, c]));
  const activeByStudent = new Map<number, any>();
  for (const e of enrollments) {
    if (e.left_at) continue;
    if (activeByStudent.has(e.student_user_id)) {
      fetchErrors.push({
        entitas: "murid",
        kunci: String(e.student_user_id),
        pesan: `Murid pusat ${e.student_nama ?? e.student_user_id} punya lebih dari satu enrolmen aktif pada periode ini; yang pertama dipakai. Betulkan enrolmennya di GezyLogin.`,
      });
      continue;
    }
    activeByStudent.set(e.student_user_id, e);
  }
  const daftarKelas = await mapPool(classes, 8, async (cls) => {
    try {
      const data = await client.get(`/api/directory/classes/${cls.id}/students`);
      return { cls, students: data.students ?? [] };
    } catch (e: any) {
      fetchErrors.push({
        entitas: "murid",
        kunci: cls.code,
        pesan: `Daftar siswa kelas ${cls.code} tidak bisa diambil (${e?.message ?? e}); data enrolmen tetap dipakai, NIS mungkin belum mutakhir.`,
      });
      return { cls, students: [] as any[] };
    }
  });
  const dariDaftar = new Map<string, any>();
  for (const { cls, students } of daftarKelas) {
    for (const s of students) {
      if (!dariDaftar.has(String(s.sub)))
        dariDaftar.set(String(s.sub), { ...s, class_id: cls.id, class_code: cls.code });
    }
  }

  const studentsBySub = new Map<string, CentralStudent>();
  for (const e of activeByStudent.values()) {
    const d = dariDaftar.get(String(e.student_user_id));
    const cls = classById.get(e.class_id);
    studentsBySub.set(String(e.student_user_id), {
      sub: String(e.student_user_id),
      name: d?.name ?? e.student_nama ?? String(e.student_user_id),
      username: d?.username ?? String(e.student_user_id),
      nis: teksAtauNull(d?.nis),
      status: "aktif",
      class_id: e.class_id,
      class_code: cls?.code ?? e.class_code ?? "",
      enrolmen_aktif: true,
      enrollment_id: e.id == null ? null : Number(e.id),
      parents: [],
      profil_ok: false,
      ...fieldFoto(d),
    });
  }
  // Murid enrolmen tertutup saja: disertakan supaya penutupannya
  // tertangkap; kelasnya tidak dipindahkan, tautan ortu dipertahankan.
  for (const e of enrollments) {
    if (!e.left_at || studentsBySub.has(String(e.student_user_id))) continue;
    const cls = classById.get(e.class_id);
    studentsBySub.set(String(e.student_user_id), {
      sub: String(e.student_user_id),
      name: e.student_nama ?? String(e.student_user_id),
      username: String(e.student_user_id),
      nis: null,
      status: "aktif",
      class_id: e.class_id,
      class_code: cls?.code ?? e.class_code ?? "",
      enrolmen_aktif: false,
      enrollment_id: e.id == null ? null : Number(e.id),
      parents: [],
      profil_ok: false,
    });
  }

  const aktifStudents = [...studentsBySub.values()].filter((s) => s.enrolmen_aktif);
  await mapPool(aktifStudents, 10, async (s) => {
    try {
      const profile = await client.userProfile(Number(s.sub));
      s.nis =
        s.nis ??
        teksAtauNull(
          (profile.identities ?? []).find((i: any) => i.type === "NIS")?.value,
        );
      s.status = profile.status ?? s.status;
      Object.assign(s, fieldFoto(profile));
      if (profile.name) s.name = profile.name;
      if (profile.username) s.username = profile.username;
      s.parents = (profile.parents ?? [])
        .filter((p: any) => p && p.sub != null && p.username)
        .map((p: any) => ({
          sub: String(p.sub),
          name: String(p.name ?? p.username),
          username: String(p.username),
          status: "aktif",
          ...fieldFoto(p),
        }));
      s.profil_ok = true;
    } catch (e: any) {
      fetchErrors.push({
        entitas: "murid",
        kunci: s.username,
        pesan: `Profil murid ${s.name} tidak bisa diambil (${e?.message ?? e}); tautan orang tua dan statusnya mungkin belum mutakhir pada putaran ini.`,
      });
    }
  });

  // Status ortu dari profilnya sendiri (parents[] tidak membawa status).
  const ortuBySub = new Map<string, CentralParent>();
  for (const s of aktifStudents) {
    for (const p of s.parents) if (!ortuBySub.has(p.sub)) ortuBySub.set(p.sub, p);
  }
  await mapPool([...ortuBySub.values()], 10, async (p) => {
    try {
      const profile = await client.userProfile(Number(p.sub));
      p.status = profile.status ?? p.status;
      Object.assign(p, fieldFoto(profile));
      if (profile.name) p.name = profile.name;
      if (profile.username) p.username = profile.username;
    } catch (e: any) {
      fetchErrors.push({
        entitas: "ortu",
        kunci: p.username,
        pesan: `Profil orang tua ${p.name} tidak bisa diambil (${e?.message ?? e}); statusnya mungkin belum mutakhir pada putaran ini.`,
      });
    }
  });

  return {
    period,
    classes,
    subjects,
    staff,
    assignments,
    students: [...studentsBySub.values()],
    events,
    lastEventId,
    version,
    school,
    staffFetchOk,
    fetchErrors,
    catatan,
  };
}

// ---------- Penerapan snapshot (simulasi = rollback) ----------

export interface GrupRingkasan {
  tambah: number;
  ubah: number;
  nonaktif: number;
  gagal: number;
}
export interface SyncSummary {
  periode: GrupRingkasan;
  kelas: GrupRingkasan;
  guru: GrupRingkasan;
  murid: GrupRingkasan;
  ortu: GrupRingkasan;
  peristiwa_diproses: number;
}
export interface BelumTertaut {
  sub: string;
  name: string;
  username: string;
  nip?: string | null;
  nis?: string | null;
  roles?: string[];
}
export interface HasilTerapkan {
  summary: SyncSummary;
  barisGagal: BarisGagal[];
  catatan: string[];
  detail: {
    guru_baru: string[];
    murid_baru: string[];
    guru_naik_admin: string[];
    guru_turun_admin: string[];
    guru_belum_tertaut: BelumTertaut[];
    murid_belum_tertaut: BelumTertaut[];
    ortu_belum_tertaut: BelumTertaut[];
  };
}

function grupKosong(): GrupRingkasan {
  return { tambah: 0, ubah: 0, nonaktif: 0, gagal: 0 };
}
export function emptySummary(): SyncSummary {
  return {
    periode: grupKosong(),
    kelas: grupKosong(),
    guru: grupKosong(),
    murid: grupKosong(),
    ortu: grupKosong(),
    peristiwa_diproses: 0,
  };
}

/**
 * Selaraskan peran pengguna tertaut dengan peran pusat.
 * Naik app_admin berlingkup -> admin titipan; turun hanya admin
 * titipan yang pusat kini hanya beri guru/kepsek, dan hanya bila
 * bukan admin aktif terakhir (turun mencabut sesi). Admin lokal
 * murni tidak pernah diturunkan. Flag lokal guru (is_bk/is_staf/
 * jabatan) tidak disentuh di sini.
 */
export function selaraskanPenggunaTertaut(
  db: Database,
  userId: number,
  roles: string[],
): { peranBaru: string | null; catatan: string | null } {
  const u = db.query("SELECT * FROM users WHERE id = ?").get(userId) as any;
  if (!u) return { peranBaru: null, catatan: null };
  let catatan: string | null = null;
  let peranBaru = peranSelarasTertaut(u, roles);
  const titipan = adminTitipanPusat(roles);
  if (peranBaru === "guru" && u.role === "admin") {
    const jumlahAdmin = (
      db.query("SELECT COUNT(*) c FROM users WHERE role = 'admin' AND aktif = 1").get() as any
    ).c as number;
    if (!bolehTurunDariAdmin(jumlahAdmin)) {
      catatan = `Peran ${u.username} tidak diturunkan dari admin: ia admin aktif terakhir di GezyRaport. Angkat admin lain dulu, lalu sinkronkan lagi.`;
      peranBaru = null;
    }
  }
  let adminDariPusat = Number(u.admin_dari_pusat ?? 0);
  if (titipan) adminDariPusat = 1;
  else if (peranBaru === "guru" || (u.role !== "admin" && peranBaru !== "admin"))
    adminDariPusat = 0;
  if (u.role === "admin" && !titipan && peranBaru !== "guru" && !u.admin_dari_pusat)
    adminDariPusat = 0;
  db.query(
    "UPDATE users SET role = ?, admin_dari_pusat = ?, central_roles = ? WHERE id = ?",
  ).run(peranBaru ?? u.role, adminDariPusat, JSON.stringify(roles), userId);
  if (peranBaru === "guru" && u.role === "admin") {
    db.query("DELETE FROM sessions WHERE user_id = ?").run(userId);
  }
  return { peranBaru, catatan };
}

function statusAktif(status: string): boolean {
  return status !== "nonaktif";
}

/**
 * Pesan Baris Gagal bentrok tautan guru: sebutkan baris lokal persisnya
 * (username lokal, nama guru lokal, akun pusat pemegang tautan) dan jalur
 * pencocokannya, supaya admin tahu baris mana yang dilepas tautannya.
 * Pola GezyDafnil 1.1.4 — kejadian live di sana: guru pusat bentrok lewat
 * NIP pusat yang berbeda dari username, dan pesan lama tidak menyebut
 * baris lokal mana pun sehingga tidak bisa dibetulkan. Dipakai jalur
 * Simulasi maupun Terapkan (applySnapshot yang sama, simulasi rollback).
 */
export function pesanBentrokTautanGuru(
  t: { name: string; username: string; nip: string | null },
  lama: { username: string; central_user_id: number | null },
  namaLokal: string | null | undefined,
  jalur: string,
): string {
  const nipPusat = t.nip && t.nip !== t.username ? `, NIP pusat ${t.nip}` : "";
  const nama = namaLokal ? ` (nama guru lokal ${namaLokal})` : "";
  return (
    `Guru pusat ${t.name} (username ${t.username}${nipPusat}) bentrok dengan ` +
    `baris lokal username "${lama.username}"${nama} yang sudah tertaut ke akun ` +
    `GezyLogin lain (akun pusat #${lama.central_user_id}), cocok lewat ${jalur}. ` +
    `Tidak diubah — lepas tautan baris lokal "${lama.username}" di menu ` +
    `Pengguna (tombol Lepas tautan), lalu sinkronkan lagi.`
  );
}

/**
 * Pesan Baris Gagal bentrok tautan akun murid/ortu: baris lokal persisnya
 * (username lokal, nama lokal bila dikenal, akun pusat pemegang tautan)
 * + jalur cocoknya, dengan jalan keluar yang sama (Lepas tautan).
 */
export function pesanBentrokTautanAkun(
  t: { name: string; username: string },
  lama: { username: string; central_user_id: number | null },
  namaLokal: string | null | undefined,
  jalur: string,
  sebutanPusat: string,
): string {
  const nama = namaLokal ? ` (nama lokal ${namaLokal})` : "";
  return (
    `${sebutanPusat} pusat ${t.name} (username ${t.username}) bentrok dengan ` +
    `baris lokal username "${lama.username}"${nama} yang sudah tertaut ke akun ` +
    `GezyLogin lain (akun pusat #${lama.central_user_id}), cocok lewat ${jalur}. ` +
    `Tidak diubah — lepas tautan baris lokal "${lama.username}" di menu ` +
    `Pengguna (tombol Lepas tautan), lalu sinkronkan lagi.`
  );
}

/**
 * Terapkan snapshot pusat ke database lokal. Setiap baris dalam
 * savepoint sendiri (Baris Gagal per baris). `simulasi: true`
 * membungkus semuanya dalam transaksi yang di-rollback.
 * Pusat HANYA menyentuh kolom identitas: nama, NIP, NIS, kelas
 * murid, status aktif, tautan pusat, peran akun. Flag BK/staf/
 * jabatan, wali kelas, ampuhan guru_mapel/bk_kelas, rentang nilai,
 * nilai/catatan, dan desain kop TIDAK ditimpa sinkronisasi.
 * Periode aktif pusat menyelaraskan semester/tahun aktif di
 * desain_raport (bukan kop/nama/footer cetak).
 */
export function applySnapshot(
  db: Database,
  snap: CentralSnapshot,
  opts: { simulasi: boolean; hashBaru: string },
): HasilTerapkan {
  const summary = emptySummary();
  const barisGagal: BarisGagal[] = [...snap.fetchErrors];
  const catatan: string[] = [...snap.catatan];
  const detail: HasilTerapkan["detail"] = {
    guru_baru: [], murid_baru: [], guru_naik_admin: [], guru_turun_admin: [],
    guru_belum_tertaut: [], murid_belum_tertaut: [], ortu_belum_tertaut: [],
  };
  for (const g of snap.fetchErrors) {
    const grup = (summary as any)[g.entitas];
    if (grup && typeof grup.gagal === "number") grup.gagal++;
  }
  let savepointKe = 0;
  const coba = (entitas: keyof SyncSummary, kunci: string, fn: () => void): boolean => {
    const nama = `sp_${++savepointKe}`;
    db.exec(`SAVEPOINT ${nama}`);
    try {
      fn();
      db.exec(`RELEASE ${nama}`);
      return true;
    } catch (e: any) {
      try { db.exec(`ROLLBACK TO ${nama}`); db.exec(`RELEASE ${nama}`); } catch { /* abaikan */ }
      barisGagal.push({ entitas: String(entitas), kunci, pesan: String(e?.message ?? e) });
      const grup = (summary as any)[entitas];
      if (grup && typeof grup.gagal === "number") grup.gagal++;
      return false;
    }
  };

  db.exec("BEGIN");
  try {
    // ----- Periode aktif pusat -> semester/tahun aktif lokal -----
    const period = snap.period!;
    coba("periode", `${period.academic_year} ${period.semester}`, () => {
      const d = db.query("SELECT semester_aktif, tahun_ajaran_aktif FROM desain_raport WHERE id = 1").get() as any;
      if (!d) {
        db.query(
          "INSERT INTO desain_raport (id, semester_aktif, tahun_ajaran_aktif) VALUES (1, ?, ?)",
        ).run(period.semester, period.academic_year);
        summary.periode.tambah++;
      } else if (d.semester_aktif !== period.semester || d.tahun_ajaran_aktif !== period.academic_year) {
        db.query("UPDATE desain_raport SET semester_aktif = ?, tahun_ajaran_aktif = ? WHERE id = 1")
          .run(period.semester, period.academic_year);
        summary.periode.ubah++;
        catatan.push(`Periode aktif diselaraskan ke ${period.semester} ${period.academic_year} dari GezyLogin; nilai periode lama tetap tersimpan.`);
      }
    });

    // ----- Kelas: cocok central id -> kode -> nama -----
    const kelasLokalByCentral = new Map<number, number>();
    for (const cls of snap.classes) {
      coba("kelas", cls.code, () => {
        let row = db.query("SELECT * FROM kelas WHERE central_class_id = ?").get(cls.id) as any;
        if (!row) row = db.query("SELECT * FROM kelas WHERE central_class_id IS NULL AND kode = ? ORDER BY id LIMIT 1").get(cls.code) as any;
        if (!row) row = db.query("SELECT * FROM kelas WHERE central_class_id IS NULL AND (nama = ? OR nama = ?) ORDER BY id LIMIT 1").get(cls.code, cls.name) as any;
        const aktif = statusAktif(cls.status) ? 1 : 0;
        if (row) {
          if (!row.central_class_id || row.kode !== cls.code || Number(row.aktif ?? 1) !== aktif)
            summary.kelas.ubah++;
          // wali_guru_id lokal TIDAK ditimpa.
          db.query(
            "UPDATE kelas SET kode = ?, tingkat = COALESCE(NULLIF(?, ''), tingkat), tahun_ajaran = ?, semester = ?, aktif = ?, central_class_id = ? WHERE id = ?",
          ).run(cls.code, cls.level, period.academic_year, period.semester, aktif, cls.id, row.id);
          kelasLokalByCentral.set(cls.id, Number(row.id));
        } else {
          const info: any = db.query(
            "INSERT INTO kelas (nama, kode, tingkat, tahun_ajaran, semester, aktif, central_class_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
          ).run(cls.name || cls.code, cls.code, cls.level || null, period.academic_year, period.semester, aktif, cls.id);
          kelasLokalByCentral.set(cls.id, Number(info.lastInsertRowid));
          summary.kelas.tambah++;
        }
      });
    }
    const kelasHilang = db.query(
      "SELECT * FROM kelas WHERE central_class_id IS NOT NULL AND aktif = 1",
    ).all() as any[];
    for (const row of kelasHilang) {
      if (!kelasLokalByCentral.has(Number(row.central_class_id))) {
        db.query("UPDATE kelas SET aktif = 0 WHERE id = ?").run(row.id);
        summary.kelas.nonaktif++;
        catatan.push(`Kelas ${row.nama} tidak ada lagi di daftar pusat periode aktif; dinonaktifkan lokal, nilai lamanya tetap utuh.`);
      }
    }

    // ----- Staf: guru (termasuk tanpa ampuhan) + pengawas/kepsek
    // hanya-lihat + app_admin (peranJit memetakan semuanya) -----
    const userLokalBySub = new Map<string, number>();
    let stafDilewati = 0;
    for (const s of snap.staff) {
      const peran = peranJit(s.roles);
      if (!peran || peran === "siswa") { stafDilewati++; continue; }
      coba("guru", s.username, () => {
        const cocok = new Map<number, any>();
        const jalurCocok = new Map<number, string>();
        const byCentral = db.query("SELECT * FROM users WHERE central_user_id = ?").get(Number(s.sub)) as any;
        if (byCentral) {
          cocok.set(Number(byCentral.id), byCentral);
          jalurCocok.set(Number(byCentral.id), `akun pusat #${s.sub}`);
        }
        if (s.nip) {
          const byNip = db.query(
            "SELECT u.* FROM guru g JOIN users u ON u.id = g.user_id WHERE g.nip = ? AND g.nip != ''",
          ).all(s.nip) as any[];
          for (const r of byNip) {
            if (!cocok.has(Number(r.id))) {
              cocok.set(Number(r.id), r);
              jalurCocok.set(Number(r.id), `NIP pusat ${s.nip}`);
            }
          }
        }
        const byUsername = db.query("SELECT * FROM users WHERE username = ?").get(s.username) as any;
        if (byUsername && !cocok.has(Number(byUsername.id))) {
          cocok.set(Number(byUsername.id), byUsername);
          jalurCocok.set(Number(byUsername.id), `username pusat ${s.username}`);
        }
        if (cocok.size > 1) {
          const daftar = [...cocok.values()]
            .map((r) => `"${r.username}" (cocok lewat ${jalurCocok.get(Number(r.id))}${r.central_user_id != null ? `, tertaut akun pusat #${r.central_user_id}` : ", belum tertaut"})`)
            .join(" dan ");
          throw new Error(
            `Guru pusat ${s.name} (username ${s.username}${s.nip && s.nip !== s.username ? `, NIP pusat ${s.nip}` : ""}) cocok ke lebih dari satu akun lokal: ${daftar}. ` +
            `Tidak diubah — betulkan NIP/username baris lokal yang salah (atau lepas tautannya di menu Pengguna bila tertaut ke akun pusat lain), lalu sinkronkan lagi.`,
          );
        }
        let row = [...cocok.values()][0] ?? null;
        if (row && row.central_user_id != null && String(row.central_user_id) !== s.sub) {
          const guruLokal = db.query("SELECT nama FROM guru WHERE user_id = ?").get(row.id) as any;
          throw new Error(pesanBentrokTautanGuru(
            s,
            { username: row.username, central_user_id: Number(row.central_user_id) },
            guruLokal?.nama,
            jalurCocok.get(Number(row.id)) ?? `username pusat ${s.username}`,
          ));
        }
        if (row && row.role === "siswa")
          throw new Error(`Username ${row.username} dipakai akun siswa lokal, tetapi di pusat adalah guru ${s.name}. Ganti username salah satunya, lalu sinkronkan lagi.`);
        const aktif = statusAktif(s.status) ? 1 : 0;
        if (!row && !aktif) {
          // Guru pusat nonaktif (mis. sudah keluar/pensiun) yang
          // belum punya akun lokal: jangan lahirkan akun baru.
          // Profil guru lokal tanpa akun yang sudah ada tetap
          // ditandai nonaktif supaya riwayatnya jelas.
          let profil = db.query("SELECT * FROM guru WHERE central_user_id = ?").get(Number(s.sub)) as any;
          if (!profil && s.nip)
            profil = db.query("SELECT * FROM guru WHERE nip = ? AND nip != ''").get(s.nip) as any;
          if (profil) {
            if (Number(profil.aktif ?? 1) !== 0) summary.guru.nonaktif++;
            db.query("UPDATE guru SET central_user_id = ?, central_status = ?, aktif = 0 WHERE id = ?")
              .run(Number(s.sub), s.status, profil.id);
            catatan.push(`Guru pusat ${s.name} (${s.username}) berstatus nonaktif di GezyLogin; profil guru lokal "${profil.nama}" ditandai nonaktif, akun baru tidak dibuat.`);
          } else {
            catatan.push(`Guru pusat ${s.name} (${s.username}) berstatus nonaktif di GezyLogin dan belum ada di GezyRaport; dilewati, tidak ditambah.`);
          }
          return;
        }
        if (!row) {
          // Belum tertaut & belum dikenal: tampilkan untuk penautan
          // manual pada Simulasi; Terapkan membuat akun baru.
          detail.guru_belum_tertaut.push({ sub: s.sub, name: s.name, username: s.username, nip: s.nip, roles: s.roles });
          const info: any = db.query(
            "INSERT INTO users (username, password_hash, role, created_at, aktif, central_user_id, central_status, central_roles, admin_dari_pusat) VALUES (?, ?, ?, datetime('now'), ?, ?, ?, ?, ?)",
          ).run(s.username, opts.hashBaru, peran, aktif, Number(s.sub), s.status, JSON.stringify(s.roles), peran === "admin" ? 1 : 0);
          row = { id: Number(info.lastInsertRowid), username: s.username, role: peran };
          summary.guru.tambah++;
          detail.guru_baru.push(`${s.name} (${s.username})`);
        } else {
          if (!row.central_user_id) summary.guru.ubah++;
          db.query("UPDATE users SET central_user_id = ?, central_status = ?, aktif = ? WHERE id = ?")
            .run(Number(s.sub), s.status, aktif, row.id);
          if (!aktif) {
            db.query("DELETE FROM sessions WHERE user_id = ?").run(row.id);
            summary.guru.nonaktif++;
          }
        }
        userLokalBySub.set(s.sub, Number(row.id));
        // Profil guru: nama/NIP/status saja; is_bk/is_staf/jabatan
        // dan ampuhan lokal tidak ditimpa.
        let guru = db.query("SELECT * FROM guru WHERE user_id = ?").get(row.id) as any;
        if (!guru) guru = db.query("SELECT * FROM guru WHERE central_user_id = ?").get(Number(s.sub)) as any;
        if (guru) {
          db.query("UPDATE guru SET user_id = COALESCE(user_id, ?), nama = ?, nip = COALESCE(?, nip), central_user_id = ?, central_status = ?, aktif = ? WHERE id = ?")
            .run(row.id, s.name, s.nip, Number(s.sub), s.status, aktif, guru.id);
        } else {
          db.query("INSERT INTO guru (user_id, nama, nip, central_user_id, central_status, aktif) VALUES (?, ?, ?, ?, ?, ?)")
            .run(row.id, s.name, s.nip, Number(s.sub), s.status, aktif);
        }
        const sebelum = (db.query("SELECT role FROM users WHERE id = ?").get(row.id) as any)?.role;
        const hasil = selaraskanPenggunaTertaut(db, Number(row.id), s.roles);
        if (hasil.catatan) catatan.push(hasil.catatan);
        if (hasil.peranBaru === "admin" && sebelum !== "admin") detail.guru_naik_admin.push(`${s.name} (${s.username})`);
        if (hasil.peranBaru === "guru" && sebelum === "admin") detail.guru_turun_admin.push(`${s.name} (${s.username})`);
      });
    }
    if (stafDilewati > 0)
      catatan.push(`${stafDilewati} staf pusat tanpa peran guru/pengawas/kepsek/app_admin (mis. TU/admin pusat murni) tidak disinkronkan ke GezyRaport.`);

    // ----- Murid + akun siswa murid -----
    const siswaLokalBySub = new Map<string, number>();
    for (const st of snap.students) {
      coba("murid", st.username, () => {
        let row = db.query("SELECT * FROM siswa WHERE central_user_id = ?").get(Number(st.sub)) as any;
        if (!row && st.nis)
          row = db.query("SELECT * FROM siswa WHERE nis = ? AND central_user_id IS NULL").get(st.nis) as any;
        if (!row && st.nis) {
          const bentrok = db.query("SELECT * FROM siswa WHERE nis = ?").get(st.nis) as any;
          if (bentrok) {
            const pemegang = bentrok.central_user_id != null
              ? (db.query("SELECT username FROM users WHERE central_user_id = ?").get(bentrok.central_user_id) as any)
              : null;
            throw new Error(
              `Murid pusat ${st.name} (username ${st.username}, NIS pusat ${st.nis}) bentrok dengan ` +
              `baris lokal siswa "${bentrok.nama}" (NIS ${bentrok.nis}) yang sudah tertaut ke akun ` +
              `GezyLogin lain (akun pusat #${bentrok.central_user_id}${pemegang ? `, username lokal "${pemegang.username}"` : ""}), cocok lewat NIS pusat ${st.nis}. ` +
              `Tidak diubah — ${pemegang ? `lepas tautan baris lokal "${pemegang.username}" di menu Pengguna (tombol Lepas tautan) bila memang salah taut, atau betulkan NIS-nya` : "betulkan NIS-nya"}, lalu sinkronkan lagi.`,
            );
          }
        }
        const kelasId = kelasLokalByCentral.get(st.class_id) ?? null;
        const aktif = st.enrolmen_aktif && statusAktif(st.status) ? 1 : 0;
        if (!row && !statusAktif(st.status)) {
          // Murid pusat nonaktif (sudah keluar sekolah) yang belum
          // ada lokal: lewati, jangan ditambah sebagai murid baru.
          // Kejadian live 21 Des 2026: 4 murid keluar yang sudah
          // dinonaktifkan di GezyLogin tampil "Murid baru" di
          // Simulasi sinkronisasi pertama.
          catatan.push(`Murid pusat ${st.name} (${st.nis ?? st.username}) berstatus nonaktif di GezyLogin dan belum ada di GezyRaport; dilewati, tidak ditambah.`);
          return;
        }
        if (!row) {
          detail.murid_belum_tertaut.push({ sub: st.sub, name: st.name, username: st.username, nis: st.nis });
          if (!st.nis)
            throw new Error(`Murid pusat ${st.name} (${st.username}) belum punya NIS, padahal NIS wajib di GezyRaport. Isi NIS-nya di GezyLogin, lalu sinkronkan lagi.`);
          const info: any = db.query(
            "INSERT INTO siswa (nis, nama, kelas_id, central_user_id, central_status, aktif) VALUES (?, ?, ?, ?, ?, ?)",
          ).run(st.nis, st.name, kelasId, Number(st.sub), st.status, aktif);
          row = { id: Number(info.lastInsertRowid), user_id: null };
          summary.murid.tambah++;
          detail.murid_baru.push(`${st.name} (${st.nis})`);
        } else {
          if (!row.central_user_id) summary.murid.ubah++;
          // Kelas hanya dipindah bila enrolmen aktif; enrolmen
          // tertutup menonaktifkan tanpa memindah kelas (riwayat).
          if (st.enrolmen_aktif) {
            db.query("UPDATE siswa SET nama = ?, nis = COALESCE(?, nis), kelas_id = COALESCE(?, kelas_id), central_user_id = ?, central_status = ?, aktif = ? WHERE id = ?")
              .run(st.name, st.nis, kelasId, Number(st.sub), st.status, aktif, row.id);
            if (!aktif && Number(row.aktif ?? 1) !== 0) summary.murid.nonaktif++;
          } else {
            db.query("UPDATE siswa SET central_user_id = ?, central_status = ?, aktif = 0 WHERE id = ?")
              .run(Number(st.sub), st.status, row.id);
            if (Number(row.aktif ?? 1) !== 0) summary.murid.nonaktif++;
          }
        }
        siswaLokalBySub.set(st.sub, Number(row.id));
        // Akun siswa murid pusat (terpisah dari akun ortu). Akun
        // bersama lama siswa.user_id (username=NIS) dibiarkan.
        let akun = db.query("SELECT * FROM users WHERE central_user_id = ?").get(Number(st.sub)) as any;
        if (!akun) {
          const kandidat = db.query("SELECT * FROM users WHERE username = ?").get(st.username) as any;
          if (kandidat) {
            if (kandidat.central_user_id != null && String(kandidat.central_user_id) !== st.sub) {
              const siswaLokal = db.query(
                "SELECT s.nama FROM siswa_links l JOIN siswa s ON s.id = l.siswa_id WHERE l.user_id = ? ORDER BY l.siswa_id LIMIT 1",
              ).get(kandidat.id) as any;
              throw new Error(pesanBentrokTautanAkun(
                st,
                { username: kandidat.username, central_user_id: Number(kandidat.central_user_id) },
                siswaLokal?.nama,
                `username pusat ${st.username}`,
                "Murid",
              ));
            }
            if (kandidat.role !== "siswa")
              throw new Error(`Username ${st.username} dipakai akun ${kandidat.role} lokal, tetapi di pusat adalah murid ${st.name}.`);
            akun = kandidat;
            db.query("UPDATE users SET central_user_id = ? WHERE id = ?").run(Number(st.sub), akun.id);
          }
        }
        if (!akun && statusAktif(st.status)) {
          const info: any = db.query(
            "INSERT INTO users (username, password_hash, role, created_at, aktif, central_user_id, central_status, central_roles) VALUES (?, ?, 'siswa', datetime('now'), ?, ?, ?, '[\"murid\"]')",
          ).run(st.username, opts.hashBaru, aktif, Number(st.sub), st.status);
          akun = { id: Number(info.lastInsertRowid) };
        } else if (akun) {
          db.query("UPDATE users SET central_status = ?, aktif = ? WHERE id = ?").run(st.status, aktif, akun.id);
          if (!aktif) db.query("DELETE FROM sessions WHERE user_id = ?").run(akun.id);
        }
        // Murid nonaktif yang baris siswanya sudah ada lokal tetapi
        // akunnya belum: baris siswa di atas sudah ditandai
        // nonaktif; akun login baru tidak dibuatkan.
        if (akun) {
          db.query(
            "INSERT INTO siswa_links (user_id, siswa_id, jenis) VALUES (?, ?, 'murid') ON CONFLICT(user_id, siswa_id) DO UPDATE SET jenis = 'murid'",
          ).run(akun.id, row.id);
          userLokalBySub.set(st.sub, Number(akun.id));
        }
      });
    }

    // ----- Akun ortu + tautan anak (parents[] profil murid) -----
    const ortuAnak = new Map<string, { parent: CentralParent; anakSub: string[] }>();
    for (const st of snap.students) {
      // Hanya anak yang baris siswanya benar-benar ada lokal
      // sesudah putaran murid: murid nonaktif baru yang dilewati
      // (atau baris murid yang gagal) tidak boleh melahirkan akun
      // ortu yatim / memangkas tautan ortu yang sudah ada.
      if (!st.enrolmen_aktif || !st.profil_ok || !siswaLokalBySub.has(st.sub)) continue;
      for (const p of st.parents) {
        const e = ortuAnak.get(p.sub) ?? { parent: p, anakSub: [] };
        e.anakSub.push(st.sub);
        ortuAnak.set(p.sub, e);
      }
    }
    for (const { parent: p, anakSub } of ortuAnak.values()) {
      coba("ortu", p.username, () => {
        let akun = db.query("SELECT * FROM users WHERE central_user_id = ?").get(Number(p.sub)) as any;
        if (!akun) {
          const kandidat = db.query("SELECT * FROM users WHERE username = ?").get(p.username) as any;
          if (kandidat) {
            if (kandidat.central_user_id != null && String(kandidat.central_user_id) !== p.sub) {
              const anakLokal = db.query(
                "SELECT s.nama FROM siswa_links l JOIN siswa s ON s.id = l.siswa_id WHERE l.user_id = ? ORDER BY l.siswa_id LIMIT 1",
              ).get(kandidat.id) as any;
              throw new Error(pesanBentrokTautanAkun(
                p,
                { username: kandidat.username, central_user_id: Number(kandidat.central_user_id) },
                anakLokal?.nama ? `orang tua dari ${anakLokal.nama}` : null,
                `username pusat ${p.username}`,
                "Orang tua",
              ));
            }
            if (kandidat.role !== "siswa")
              throw new Error(`Username ${p.username} dipakai akun ${kandidat.role} lokal, tetapi di pusat adalah orang tua ${p.name}.`);
            akun = kandidat;
            db.query("UPDATE users SET central_user_id = ? WHERE id = ?").run(Number(p.sub), akun.id);
            summary.ortu.ubah++;
          }
        }
        const aktif = statusAktif(p.status) ? 1 : 0;
        if (!akun && !aktif) {
          // Ortu pusat nonaktif yang belum punya akun lokal:
          // lewati, jangan lahirkan akun baru.
          catatan.push(`Orang tua pusat ${p.name} (${p.username}) berstatus nonaktif di GezyLogin dan belum ada di GezyRaport; dilewati, tidak ditambah.`);
          return;
        }
        if (!akun) {
          detail.ortu_belum_tertaut.push({ sub: p.sub, name: p.name, username: p.username });
          const info: any = db.query(
            "INSERT INTO users (username, password_hash, role, created_at, aktif, central_user_id, central_status, central_roles) VALUES (?, ?, 'siswa', datetime('now'), ?, ?, ?, '[\"ortu\"]')",
          ).run(p.username, opts.hashBaru, aktif, Number(p.sub), p.status);
          akun = { id: Number(info.lastInsertRowid) };
          summary.ortu.tambah++;
        } else {
          db.query("UPDATE users SET central_status = ?, aktif = ? WHERE id = ?").run(p.status, aktif, akun.id);
          if (!aktif) { db.query("DELETE FROM sessions WHERE user_id = ?").run(akun.id); summary.ortu.nonaktif++; }
        }
        userLokalBySub.set(p.sub, Number(akun.id));
        const anakIds = anakSub.map((sub) => siswaLokalBySub.get(sub)).filter((x): x is number => x != null);
        for (const siswaId of anakIds) {
          db.query(
            "INSERT INTO siswa_links (user_id, siswa_id, jenis) VALUES (?, ?, 'ortu') ON CONFLICT(user_id, siswa_id) DO UPDATE SET jenis = 'ortu'",
          ).run(akun.id, siswaId);
        }
        // Tautan ortu yang tidak lagi ada di pusat dilepas (hanya
        // jenis ortu; tautan manual/murid tidak disentuh).
        const lama = db.query("SELECT siswa_id FROM siswa_links WHERE user_id = ? AND jenis = 'ortu'").all(akun.id) as any[];
        for (const l of lama) {
          if (!anakIds.includes(Number(l.siswa_id)))
            db.query("DELETE FROM siswa_links WHERE user_id = ? AND siswa_id = ? AND jenis = 'ortu'").run(akun.id, l.siswa_id);
        }
      });
    }

    // ----- Peristiwa: penonaktifan eksplisit -----
    for (const ev of snap.events) {
      summary.peristiwa_diproses++;
      if (ev.event !== "user.deactivated" || ev.entity_id == null) continue;
      coba("guru", String(ev.entity_id), () => {
        const u = db.query("SELECT * FROM users WHERE central_user_id = ?").get(ev.entity_id) as any;
        if (u && Number(u.aktif ?? 1) !== 0) {
          db.query("UPDATE users SET aktif = 0, central_status = 'nonaktif' WHERE id = ?").run(u.id);
          db.query("DELETE FROM sessions WHERE user_id = ?").run(u.id);
          catatan.push(`Akun ${u.username} dinonaktifkan mengikuti peristiwa pusat.`);
        }
        db.query("UPDATE guru SET aktif = 0, central_status = 'nonaktif' WHERE central_user_id = ?").run(ev.entity_id);
        db.query("UPDATE siswa SET aktif = 0, central_status = 'nonaktif' WHERE central_user_id = ?").run(ev.entity_id);
      });
    }
    catatan.push("Ampuhan mengajar, wali kelas, flag BK/staf/jabatan, rentang nilai, dan desain kop tidak ditimpa sinkronisasi — tetap diatur lokal.");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* abaikan */ }
    throw e;
  }
  if (opts.simulasi) db.exec("ROLLBACK");
  else db.exec("COMMIT");
  return { summary, barisGagal, catatan, detail };
}

// ---------- Nama sekolah / footer / saklar kelola lokal pusat ----------
//
// Satu sumber untuk nama sekolah yang TAMPIL dan baris pertama
// footer, hanya pada mode terintegrasi:
//   GET /api/directory/school
//     -> {"name":..., "footer_text":..., "local_master_management": bool}
// Nilai terakhir yang berhasil diambil disimpan di app_settings
// (kunci 'nama_sekolah_pusat'). Pusat mati/field kosong -> nilai
// terakhir tetap tampil; belum pernah berhasil -> pengaturan lokal
// (mode mandiri tampil persis seperti sebelumnya, tanpa hardcode
// nama sekolah mana pun).
//
// Saklar kelola lokal: true = Aktif, false tegas = Baca-saja
// (mutasi master ditolak 403). Belum pernah tahu -> Aktif.
// Reset sandi + nonaktifkan akun tidak dikunci saklar ini;
// nilai/catatan/rentang/mapel/desain kop operasional juga tidak.

export const TEKS_FOOTER_BAWAAN = "© 2026 GezyTech App · Dikembangkan oleh PakGun";
const KUNCI_SEKOLAH_PUSAT = "nama_sekolah_pusat";

export interface SekolahPusat {
  name: string | null;
  footerText: string | null;
  kelolaMasterLokal: boolean | null;
  fetchedAt: number | null;
}

function rapikanTeks(v: unknown, maks: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim().slice(0, maks).trim();
  return s || null;
}

function objekSekolah(data: unknown): Record<string, unknown> | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.school && typeof d.school === "object")
    return d.school as Record<string, unknown>;
  return d;
}

export function parseSekolahPusat(data: unknown): Omit<SekolahPusat, "fetchedAt"> {
  const s = objekSekolah(data);
  const d = (data ?? {}) as Record<string, unknown>;
  const name =
    rapikanTeks(s?.name ?? s?.nama, 120) ??
    (typeof d.school === "string" ? rapikanTeks(d.school, 120) : null);
  const footerText = rapikanTeks(
    s?.footer_text ?? s?.footerText ?? s?.teks_footer ?? d.footer_text,
    240,
  );
  const v = s?.local_master_management ?? d.local_master_management;
  const kelolaMasterLokal =
    v === true || v === 1 || v === "1"
      ? true
      : v === false || v === 0 || v === "0"
        ? false
        : null;
  return { name, footerText, kelolaMasterLokal };
}

export function bacaSekolahPusat(db: Database): SekolahPusat {
  const kosong: SekolahPusat = {
    name: null, footerText: null, kelolaMasterLokal: null, fetchedAt: null,
  };
  try {
    const row = db
      .query("SELECT value FROM app_settings WHERE key = ?")
      .get(KUNCI_SEKOLAH_PUSAT) as any;
    if (!row?.value) return kosong;
    const parsed = JSON.parse(row.value);
    const hasil = parseSekolahPusat(parsed);
    const t = Number(parsed?.fetched_at);
    return { ...hasil, fetchedAt: Number.isFinite(t) && t > 0 ? t : null };
  } catch {
    return kosong;
  }
}

export function terapkanSekolahPusat(db: Database, data: unknown): SekolahPusat {
  const baru = parseSekolahPusat(data);
  const lama = bacaSekolahPusat(db);
  if (!baru.name && !baru.footerText && baru.kelolaMasterLokal === null) return lama;
  const gabung: SekolahPusat = {
    name: baru.name ?? lama.name,
    footerText: baru.footerText ?? lama.footerText,
    kelolaMasterLokal: baru.kelolaMasterLokal ?? lama.kelolaMasterLokal,
    fetchedAt: Date.now(),
  };
  try {
    db.query(
      "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(
      KUNCI_SEKOLAH_PUSAT,
      JSON.stringify({
        name: gabung.name,
        footer_text: gabung.footerText,
        local_master_management: gabung.kelolaMasterLokal,
        fetched_at: gabung.fetchedAt,
      }),
    );
  } catch { /* cache gagal disimpan: nilai lama tetap berlaku */ }
  return gabung;
}

/** Nama sekolah tampil: pusat hanya bila terintegrasi, selain itu lokal. */
export function namaSekolahTampil(
  db: Database,
  cfg: GezyLoginConfig,
  namaLokal: string,
): string {
  if (!isIntegrated(cfg)) return namaLokal;
  return bacaSekolahPusat(db).name ?? namaLokal;
}

export function teksFooterTampil(db: Database, cfg: GezyLoginConfig): string {
  if (!isIntegrated(cfg)) return TEKS_FOOTER_BAWAAN;
  return bacaSekolahPusat(db).footerText ?? TEKS_FOOTER_BAWAAN;
}

/**
 * Apakah kelola master lokal sedang Aktif. Hanya false tegas dari
 * pusat pada mode terintegrasi yang berarti Baca-saja.
 */
export function kelolaMasterLokalAktif(db: Database, cfg: GezyLoginConfig): boolean {
  if (!isIntegrated(cfg)) return true;
  return bacaSekolahPusat(db).kelolaMasterLokal !== false;
}

const segarTerakhir = new Map<string, number>();
/** Segarkan cache sekolah pusat di latar belakang (ter-throttle). */
export function segarkanSekolahPusatLatar(
  db: Database,
  cfg: GezyLoginConfig,
  fetchFn: FetchFn = fetch,
): void {
  if (!syncConfigured(cfg)) return;
  const terakhir = segarTerakhir.get(cfg.baseUrl) ?? 0;
  if (Date.now() - terakhir < 15 * 60_000) return;
  segarTerakhir.set(cfg.baseUrl, Date.now());
  const client = new GezyLoginClient(cfg, fetchFn);
  void client
    .school()
    .then((data) => terapkanSekolahPusat(db, data))
    .catch(() => undefined);
}

// ---------- Pengalih aplikasi ----------
//
// Daftar aplikasi Gezy yang boleh dibuka pengguna ini, diambil
// server-side dari GET /api/directory/users/:sub/apps. Kegagalan
// apa pun tidak pernah menggagalkan halaman: cadangan hanya tautan
// Portal GezyLogin (atau kosong di mode mandiri). Respons apps
// juga memuat school:{...} yang diterapkan sebagai cache nama/
// footer/saklar. Cache per pengguna 5 menit (berhasil) / 1 menit
// (gagal); render memakai cache, penyegaran di latar belakang.

export interface AplikasiGezy {
  clientId: string;
  nama: string;
  ikon: string | null;
  urutan: number;
  href: string | null;
  ssoSiap: boolean;
  diSini: boolean;
}
export interface DaftarAplikasi {
  apps: AplikasiGezy[];
  portal: string | null;
  sumber: "pusat" | "cadangan";
}
export const NAMA_APLIKASI_INI = "GezyRaport";

function teks(v: unknown): string {
  return typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
}
function urlAman(v: unknown): string | null {
  const s = teks(v);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}
function ikonAman(v: unknown): string | null {
  const s = teks(v);
  if (!s) return null;
  const url = urlAman(s);
  if (url) return url;
  return [...s].length <= 4 ? s : null;
}

export function parseDaftarAplikasi(
  data: unknown,
  clientIdSendiri: string,
): AplikasiGezy[] {
  const mentah: unknown[] = Array.isArray(data)
    ? data
    : Array.isArray((data as any)?.apps)
      ? (data as any).apps
      : Array.isArray((data as any)?.data)
        ? (data as any).data
        : [];
  const hasil: AplikasiGezy[] = [];
  const terlihat = new Set<string>();
  for (const baris of mentah) {
    if (!baris || typeof baris !== "object") continue;
    const b = baris as Record<string, unknown>;
    const clientId = teks(b.client_id ?? b.clientId ?? b.id);
    const nama = teks(b.name ?? b.nama);
    if (!nama) continue;
    const diSini =
      (clientId !== "" && clientId === clientIdSendiri) ||
      nama.toLowerCase() === NAMA_APLIKASI_INI.toLowerCase();
    const href = urlAman(b.href ?? b.url);
    if (!diSini && !href) continue;
    const kunci = clientId || nama.toLowerCase();
    if (terlihat.has(kunci)) continue;
    terlihat.add(kunci);
    const urutan = Number(b.sort_order ?? b.urutan);
    hasil.push({
      clientId,
      nama: diSini ? NAMA_APLIKASI_INI : nama,
      ikon: ikonAman(b.icon ?? b.ikon),
      urutan: Number.isFinite(urutan) ? urutan : 999,
      href,
      ssoSiap: b.sso_ready === true || b.ssoReady === true,
      diSini,
    });
  }
  if (!hasil.some((a) => a.diSini)) {
    hasil.push({
      clientId: clientIdSendiri,
      nama: NAMA_APLIKASI_INI,
      ikon: null,
      urutan: 999,
      href: null,
      ssoSiap: true,
      diSini: true,
    });
  }
  hasil.sort((a, b) => a.urutan - b.urutan || a.nama.localeCompare(b.nama, "id"));
  return hasil;
}

const cacheAplikasi = new Map<string, { sampai: number; data: DaftarAplikasi }>();
export function resetCacheAplikasi(): void {
  cacheAplikasi.clear();
}

export async function ambilDaftarAplikasi(
  db: Database,
  user: { central_user_id?: number | string | null } | null,
  cfg: GezyLoginConfig = gezyLoginConfig(),
  fetchFn: FetchFn = fetch,
): Promise<DaftarAplikasi> {
  if (!isIntegrated(cfg)) return { apps: [], portal: null, sumber: "cadangan" };
  const portal = `${cfg.baseUrl}/portal`;
  const cadangan: DaftarAplikasi = { apps: [], portal, sumber: "cadangan" };
  const sub = teks(user?.central_user_id);
  if (!sub || !cfg.clientSecret) return cadangan;
  const kunci = `${cfg.baseUrl}|${sub}`;
  const tersimpan = cacheAplikasi.get(kunci);
  if (tersimpan && tersimpan.sampai > Date.now()) return tersimpan.data;
  try {
    const client = new GezyLoginClient(cfg, fetchFn);
    const data = await client.get(
      `/api/directory/users/${encodeURIComponent(sub)}/apps`,
    );
    terapkanSekolahPusat(db, data);
    const hasil: DaftarAplikasi = {
      apps: parseDaftarAplikasi(data, cfg.clientId),
      portal,
      sumber: "pusat",
    };
    cacheAplikasi.set(kunci, { sampai: Date.now() + 5 * 60_000, data: hasil });
    return hasil;
  } catch {
    cacheAplikasi.set(kunci, { sampai: Date.now() + 60_000, data: cadangan });
    return cadangan;
  }
}

/**
 * Daftar aplikasi untuk render sinkron: cache terakhir (atau
 * cadangan Portal) sekarang, penyegaran di latar belakang.
 * Mode mandiri -> kosong (pengalih disembunyikan).
 */
export function daftarAplikasiUntukRender(
  db: Database,
  user: { central_user_id?: number | string | null } | null,
  cfg: GezyLoginConfig,
  fetchFn: FetchFn = fetch,
): DaftarAplikasi {
  if (!isIntegrated(cfg)) return { apps: [], portal: null, sumber: "cadangan" };
  const portal = `${cfg.baseUrl}/portal`;
  const sub = teks(user?.central_user_id);
  if (!sub || !cfg.clientSecret)
    return { apps: [], portal, sumber: "cadangan" };
  const kunci = `${cfg.baseUrl}|${sub}`;
  const tersimpan = cacheAplikasi.get(kunci);
  if (!tersimpan || tersimpan.sampai <= Date.now()) {
    void ambilDaftarAplikasi(db, user, cfg, fetchFn).catch(() => undefined);
  }
  return tersimpan?.data ?? { apps: [], portal, sumber: "cadangan" };
}

// ---------- Keadaan + satu putaran sinkronisasi ----------

export interface SyncStateLengkap {
  last_event_id: number;
  last_synced_at: string | null;
  last_summary: SyncSummary | null;
  mode: ModeSyncOtomatis;
  gerbang_lolos: boolean;
  status: StatusSyncOtomatis;
  jumlah_gagal: number;
  pesan: string | null;
  cek_terakhir_at: string | null;
  baris_gagal: BarisGagal[];
  catatan: string[];
}

export function syncState(db: Database): SyncStateLengkap {
  const row = db.query("SELECT * FROM sync_state WHERE id = 1").get() as any;
  const parse = (v: any, bawaan: any) => {
    if (!v) return bawaan;
    try {
      return typeof v === "string" ? JSON.parse(v) : v;
    } catch {
      return bawaan;
    }
  };
  return {
    last_event_id: Number(row?.last_event_id ?? 0),
    last_synced_at: row?.last_synced_at ?? null,
    last_summary: parse(row?.last_summary, null),
    mode: row?.mode === "manual" ? "manual" : "otomatis",
    gerbang_lolos: Number(row?.gerbang_lolos ?? 0) === 1,
    status: (["menunggu", "berhasil", "sebagian", "gagal"].includes(row?.status)
      ? row.status
      : "menunggu") as StatusSyncOtomatis,
    jumlah_gagal: Number(row?.jumlah_gagal ?? 0),
    pesan: row?.pesan ?? null,
    cek_terakhir_at: row?.cek_terakhir_at ?? null,
    baris_gagal: parse(row?.baris_gagal, []),
    catatan: parse(row?.catatan, []),
  };
}

export function setModeSyncOtomatis(db: Database, mode: ModeSyncOtomatis): void {
  db.query(
    "INSERT INTO sync_state (id, mode) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET mode = excluded.mode",
  ).run(mode);
}

export interface LaporanSinkronisasi {
  ok: boolean;
  mode: "simulasi" | "terapkan";
  trigger: TriggerSyncOtomatis;
  summary: SyncSummary;
  detail: HasilTerapkan["detail"];
  baris_gagal: BarisGagal[];
  catatan: string[];
  jumlah_gagal: number;
  status: StatusSyncOtomatis;
  last_event_id: number;
  version: number | null;
  pesan: string | null;
  durasi_ms: number;
  berjalan?: boolean;
}

let syncBerjalan: Promise<LaporanSinkronisasi> | null = null;
export function sinkronisasiSedangBerjalan(): boolean {
  return syncBerjalan !== null;
}

const detailKosong = (): HasilTerapkan["detail"] => ({
  guru_baru: [],
  murid_baru: [],
  guru_naik_admin: [],
  guru_turun_admin: [],
  guru_belum_tertaut: [],
  murid_belum_tertaut: [],
  ortu_belum_tertaut: [],
});

// ---------- Foto pengguna pusat (1.2.4) ----------

export interface OrangFotoPusat {
  sub: string;
  name: string;
  username: string;
  has_photo?: boolean;
  photo_updated_at?: string | null;
}

/** Semua orang snapshot yang bisa punya akun lokal (staf+murid+ortu). */
export function orangFotoDariSnapshot(snapshot: CentralSnapshot): OrangFotoPusat[] {
  const perSub = new Map<string, OrangFotoPusat>();
  const tambah = (o: OrangFotoPusat) => {
    const lama = perSub.get(o.sub);
    // Field foto yang diketahui menang atas yang tidak diketahui.
    if (!lama || (lama.has_photo === undefined && o.has_photo !== undefined))
      perSub.set(o.sub, o);
  };
  for (const t of snapshot.staff) tambah(t);
  for (const st of snapshot.students) {
    tambah(st);
    for (const p of st.parents) tambah(p);
  }
  return [...perSub.values()];
}

/**
 * Simpan salinan foto pusat ke users.foto_pusat untuk orang yang
 * sudah tertaut lokal (keputusanFotoPusat): hanya yang berubah
 * ditarik ulang, foto lokal lama tidak ditimpa sebelum pengguna
 * mengatur foto di pusat, penghapusan pusat diteruskan hanya
 * untuk salinan hasil sinkronisasi sebelumnya. Kegagalan per
 * orang menjadi Baris Gagal, bukan kegagalan senyap.
 */
export async function sinkronFotoPusat(
  db: Database,
  client: GezyLoginClient,
  orang: OrangFotoPusat[],
): Promise<{ barisGagal: BarisGagal[]; catatan: string[] }> {
  const barisGagal: BarisGagal[] = [];
  const catatan: string[] = [];
  let diambil = 0;
  let dihapus = 0;
  await mapPool(orang, 4, async (t) => {
    if (t.has_photo === undefined) return;
    const lokal = db
      .query(
        `SELECT id, foto_pusat IS NOT NULL AS punya_salinan,
                foto_pusat_updated_at
         FROM users WHERE central_user_id = ?`,
      )
      .get(Number(t.sub)) as any;
    if (!lokal) return;
    const keputusan = keputusanFotoPusat({
      hasPhoto: t.has_photo,
      photoUpdatedAt: t.photo_updated_at ?? null,
      punyaSalinan: Number(lokal.punya_salinan ?? 0) === 1,
      tersimpanUpdatedAt: lokal.foto_pusat_updated_at ?? null,
    });
    try {
      if (keputusan === "ambil") {
        const foto = await client.fotoPusat(Number(t.sub));
        if (!foto)
          throw new Error(
            "pusat menyatakan ada foto (has_photo) tetapi berkasnya tidak ditemukan (404)",
          );
        const tipe = tipeFotoDariBytes(foto.bytes);
        if (!tipe)
          throw new Error("berkas foto pusat bukan WebP/JPEG/PNG yang dikenal");
        db.query(
          `UPDATE users SET foto_pusat = ?, foto_pusat_tipe = ?,
                  foto_pusat_updated_at = ?
           WHERE id = ?`,
        ).run(
          Buffer.from(foto.bytes),
          tipe,
          t.photo_updated_at ?? foto.updatedAt ?? null,
          lokal.id,
        );
        diambil++;
      } else if (keputusan === "hapus") {
        db.query(
          `UPDATE users SET foto_pusat = NULL, foto_pusat_tipe = NULL,
                  foto_pusat_updated_at = ?, central_picture_url = NULL
           WHERE id = ?`,
        ).run(t.photo_updated_at ?? null, lokal.id);
        dihapus++;
      }
    } catch (e: any) {
      barisGagal.push({
        entitas: "foto",
        kunci: t.username,
        pesan: `Foto pusat ${t.name} (${t.username}) gagal disinkronkan: ${e?.message ?? e}. Foto lama di GezyRaport tetap tampil; sinkronkan lagi sesudah penyebabnya beres.`,
      });
    }
  });
  if (diambil || dihapus)
    catatan.push(
      `Foto pusat: ${diambil} salinan foto diperbarui, ${dihapus} salinan dihapus mengikuti penghapusan di GezyLogin.`,
    );
  return { barisGagal, catatan };
}

/**
 * Satu putaran sinkronisasi manual/otomatis. Simulasi tidak
 * menulis apa pun. Terapkan: Baris Gagal -> status sebagian,
 * versi tidak maju; bersih + trigger manual -> gerbang autosync
 * lolos. Laporan status ke pusat best effort (terapkan saja).
 */
export async function jalankanSinkronisasi(
  db: Database,
  opts: {
    mode: "simulasi" | "terapkan";
    trigger?: TriggerSyncOtomatis;
    cfg?: GezyLoginConfig;
    fetchFn?: FetchFn;
    client?: GezyLoginClient;
  },
): Promise<LaporanSinkronisasi> {
  const trigger = opts.trigger ?? "manual";
  if (syncBerjalan) {
    const st = syncState(db);
    return {
      ok: false,
      mode: opts.mode,
      trigger,
      summary: emptySummary(),
      detail: detailKosong(),
      baris_gagal: [],
      catatan: [],
      jumlah_gagal: 0,
      status: st.status,
      last_event_id: st.last_event_id,
      version: null,
      pesan: "Sinkronisasi lain sedang berjalan. Tunggu selesai lalu coba lagi.",
      durasi_ms: 0,
      berjalan: true,
    };
  }
  const client =
    opts.client ??
    new GezyLoginClient(opts.cfg ?? gezyLoginConfig(), opts.fetchFn ?? fetch);
  const jalan = (async (): Promise<LaporanSinkronisasi> => {
    const mulai = Date.now();
    const sebelum = syncState(db);
    try {
      const snapshot = await fetchCentralSnapshot(client, {
        sinceEventId: sebelum.last_event_id,
      });
      const hashBaru = await Bun.password.hash(
        `sso-jit:${randomBytes(32).toString("hex")}`,
        { algorithm: "argon2id" },
      );
      const hasil = applySnapshot(db, snapshot, {
        simulasi: opts.mode === "simulasi",
        hashBaru,
      });
      if (opts.mode === "simulasi") {
        const berfoto = orangFotoDariSnapshot(snapshot).filter(
          (o) => o.has_photo,
        ).length;
        if (berfoto)
          hasil.catatan.push(
            `Foto pusat: ${berfoto} orang berfoto di GezyLogin; salinan lokal hanya diperbarui saat Terapkan (Simulasi tidak menulis).`,
          );
      } else {
        const foto = await sinkronFotoPusat(
          db,
          client,
          orangFotoDariSnapshot(snapshot),
        );
        hasil.barisGagal.push(...foto.barisGagal);
        hasil.catatan.push(...foto.catatan);
      }
      const jumlahGagal = hasil.barisGagal.length;
      const status = statusDariJumlahGagal(jumlahGagal);
      if (opts.mode === "simulasi") {
        return {
          ok: true,
          mode: "simulasi",
          trigger,
          summary: hasil.summary,
          detail: hasil.detail,
          baris_gagal: hasil.barisGagal,
          catatan: hasil.catatan,
          jumlah_gagal: jumlahGagal,
          status,
          last_event_id: sebelum.last_event_id,
          version: snapshot.version,
          pesan: null,
          durasi_ms: Date.now() - mulai,
        };
      }
      const versiBaru = jumlahGagal === 0 ? snapshot.lastEventId : sebelum.last_event_id;
      const pesan =
        jumlahGagal === 0
          ? "Sinkronisasi berhasil bersih."
          : `Sinkronisasi sebagian: ${jumlahGagal} Baris Gagal, versi tidak maju.`;
      db.query(
        `INSERT INTO sync_state
           (id, last_event_id, last_synced_at, last_summary, status, jumlah_gagal,
            pesan, cek_terakhir_at, baris_gagal, catatan, gerbang_lolos)
         VALUES (1, ?, datetime('now'), ?, ?, ?, ?, datetime('now'), ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           last_event_id = excluded.last_event_id,
           last_synced_at = excluded.last_synced_at,
           last_summary = excluded.last_summary,
           status = excluded.status,
           jumlah_gagal = excluded.jumlah_gagal,
           pesan = excluded.pesan,
           cek_terakhir_at = excluded.cek_terakhir_at,
           baris_gagal = excluded.baris_gagal,
           catatan = excluded.catatan,
           gerbang_lolos = MAX(gerbang_lolos, excluded.gerbang_lolos)`,
      ).run(
        versiBaru,
        JSON.stringify(hasil.summary),
        status,
        jumlahGagal,
        pesan,
        JSON.stringify(hasil.barisGagal.slice(0, 500)),
        JSON.stringify(hasil.catatan.slice(0, 200)),
        trigger === "manual" && jumlahGagal === 0 ? 1 : 0,
      );
      if (snapshot.school) {
        try { terapkanSekolahPusat(db, snapshot.school); } catch { /* abaikan */ }
      }
      try {
        await client.reportSyncStatus(
          buatPayloadLaporanStatus({
            version: snapshot.version ?? versiBaru,
            status,
            failedRows: jumlahGagal,
            message: pesan,
            durationMs: Date.now() - mulai,
            trigger,
          }),
        );
        db.query(
          "UPDATE sync_state SET laporan_terakhir_at = datetime('now') WHERE id = 1",
        ).run();
      } catch {
        /* pusat tidak terjangkau: status lokal tetap tercatat */
      }
      return {
        ok: true,
        mode: "terapkan",
        trigger,
        summary: hasil.summary,
        detail: hasil.detail,
        baris_gagal: hasil.barisGagal,
        catatan: hasil.catatan,
        jumlah_gagal: jumlahGagal,
        status,
        last_event_id: versiBaru,
        version: snapshot.version,
        pesan,
        durasi_ms: Date.now() - mulai,
      };
    } catch (e: any) {
      const pesan = `Sinkronisasi gagal: ${e?.message ?? e}`;
      if (opts.mode === "terapkan") {
        try {
          db.query(
            `INSERT INTO sync_state (id, status, pesan, cek_terakhir_at)
             VALUES (1, 'gagal', ?, datetime('now'))
             ON CONFLICT(id) DO UPDATE SET status = 'gagal', pesan = excluded.pesan,
               cek_terakhir_at = excluded.cek_terakhir_at`,
          ).run(pesan);
          await client.reportSyncStatus(
            buatPayloadLaporanStatus({
              version: sebelum.last_event_id,
              status: "gagal",
              failedRows: 0,
              message: pesan,
              durationMs: Date.now() - mulai,
              trigger,
            }),
          );
        } catch {
          /* best effort */
        }
      }
      return {
        ok: false,
        mode: opts.mode,
        trigger,
        summary: emptySummary(),
        detail: detailKosong(),
        baris_gagal: [],
        catatan: [],
        jumlah_gagal: 0,
        status: "gagal",
        last_event_id: sebelum.last_event_id,
        version: null,
        pesan,
        durasi_ms: Date.now() - mulai,
      };
    }
  })();
  syncBerjalan = jalan;
  try {
    return await jalan;
  } finally {
    if (syncBerjalan === jalan) syncBerjalan = null;
  }
}

// ---------- Penjadwal sinkronisasi otomatis ----------

let cekBerjalan = false;
let cekTertunda: { trigger: TriggerSyncOtomatis; paksa: boolean } | null = null;
let sinkronOtomatisTerakhirMulaiMs: number | null = null;
let penjadwalAktif = false;

function catatCek(db: Database, status: StatusSyncOtomatis, pesan: string): void {
  // Cek gerbang/menunggu tidak boleh menimpa status sebagian/gagal
  // dari terapkan terakhir — Baris Gagal itu yang harus terlihat
  // admin sampai sinkronisasi berikutnya.
  try {
    db.query(
      `INSERT INTO sync_state (id, status, pesan, cek_terakhir_at)
       VALUES (1, ?, ?, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET
         pesan = CASE WHEN status IN ('sebagian','gagal') THEN pesan ELSE excluded.pesan END,
         status = CASE WHEN status IN ('sebagian','gagal') THEN status ELSE excluded.status END,
         cek_terakhir_at = excluded.cek_terakhir_at`,
    ).run(status, pesan);
  } catch { /* abaikan */ }
}

async function laporkanMenunggu(
  db: Database,
  client: GezyLoginClient,
  pesan: string,
  trigger: TriggerSyncOtomatis,
): Promise<void> {
  try {
    const row = db
      .query("SELECT laporan_terakhir_at, last_event_id FROM sync_state WHERE id = 1")
      .get() as any;
    const terakhir = row?.laporan_terakhir_at
      ? new Date(String(row.laporan_terakhir_at).replace(" ", "T") + "Z").getTime()
      : 0;
    if (Date.now() - terakhir < ANTI_SPAM_MENUNGGU_MS) return;
    await client.reportSyncStatus(
      buatPayloadLaporanStatus({
        version: Number(row?.last_event_id ?? 0),
        status: "menunggu",
        failedRows: 0,
        message: pesan,
        durationMs: 0,
        trigger,
      }),
    );
    db.query(
      "UPDATE sync_state SET laporan_terakhir_at = datetime('now') WHERE id = 1",
    ).run();
  } catch {
    /* best effort */
  }
}

/**
 * Satu putaran cek otomatis. Gerbang: env dimatikan -> saklar
 * Manual -> belum terkonfigurasi -> gerbang manual awal -> jalan.
 * Coalesce: ketukan saat berjalan menandai cek ulang sesudahnya;
 * jeda minimum antar mulai 30 detik. ambilDb adalah getter karena
 * restore backup mengganti koneksi database.
 */
export async function cekSinkronisasiOtomatis(
  ambilDb: () => Database,
  trigger: TriggerSyncOtomatis,
  paksa = false,
  cfg: GezyLoginConfig = gezyLoginConfig(),
  fetchFn: FetchFn = fetch,
): Promise<{ keputusan: string; pesan: string }> {
  if (cekBerjalan) {
    cekTertunda = { trigger, paksa: paksa || (cekTertunda?.paksa ?? false) };
    return { keputusan: "digabung", pesan: "Cek lain sedang berjalan; cek ulang dijadwalkan." };
  }
  cekBerjalan = true;
  try {
    const db = ambilDb();
    const keadaan = syncState(db);
    const keputusan = keputusanCekOtomatis({
      dimatikan: cfg.autoSyncOff,
      mode: keadaan.mode,
      terkonfigurasi: syncConfigured(cfg),
      gerbangLolos: keadaan.gerbang_lolos,
    });
    if (keputusan !== "jalan") {
      const pesan =
        keputusan === "dimatikan"
          ? "Sinkronisasi otomatis dimatikan lewat GEZYLOGIN_AUTO_SYNC=0."
          : keputusan === "manual"
            ? "Saklar sinkronisasi pada posisi Manual; otomatis tidak jalan."
            : keputusan === "menunggu-konfigurasi"
              ? "Menunggu konfigurasi GezyLogin (env/secret belum lengkap)."
              : "Menunggu sinkronisasi manual awal yang berhasil bersih (Simulasi lalu Terapkan di halaman Sinkronisasi GezyLogin).";
      catatCek(db, "menunggu", pesan);
      if (
        (keputusan === "menunggu-gerbang" || keputusan === "menunggu-konfigurasi") &&
        syncConfigured(cfg)
      ) {
        await laporkanMenunggu(db, new GezyLoginClient(cfg, fetchFn), pesan, trigger);
      }
      return { keputusan, pesan };
    }
    const sisa = sisaJedaSinkronMs(sinkronOtomatisTerakhirMulaiMs, Date.now());
    if (sisa > 0 && trigger === "ketukan") {
      cekTertunda = { trigger, paksa };
      setTimeout(() => {
        const t = cekTertunda;
        cekTertunda = null;
        if (t) void cekSinkronisasiOtomatis(ambilDb, t.trigger, t.paksa, cfg, fetchFn);
      }, sisa).unref?.();
      return {
        keputusan: "jeda",
        pesan: `Jeda minimum sinkronisasi otomatis (${Math.ceil(sisa / 1000)} detik).`,
      };
    }
    const client = new GezyLoginClient(cfg, fetchFn);
    let versiPusat: number | null = null;
    try {
      versiPusat = (await client.version())?.version ?? null;
    } catch (e: any) {
      const pesan = `Cek versi pusat gagal: ${e?.message ?? e}`;
      catatCek(db, "gagal", pesan);
      return { keputusan: "gagal", pesan };
    }
    if (versiPusat != null && !perluSinkron(versiPusat, keadaan.last_event_id, paksa)) {
      const pesan = `Data master sudah mutakhir (versi pusat ${versiPusat}).`;
      try {
        db.query(
          "UPDATE sync_state SET cek_terakhir_at = datetime('now'), pesan = ? WHERE id = 1",
        ).run(pesan);
      } catch { /* abaikan */ }
      return { keputusan: "mutakhir", pesan };
    }
    sinkronOtomatisTerakhirMulaiMs = Date.now();
    const laporan = await jalankanSinkronisasi(db, {
      mode: "terapkan",
      trigger,
      client,
    });
    return {
      keputusan: laporan.ok ? laporan.status : "gagal",
      pesan: laporan.pesan ?? "Sinkronisasi otomatis selesai.",
    };
  } finally {
    cekBerjalan = false;
    if (cekTertunda) {
      const t = cekTertunda;
      cekTertunda = null;
      setTimeout(
        () => void cekSinkronisasiOtomatis(ambilDb, t.trigger, t.paksa, cfg, fetchFn),
        1000,
      ).unref?.();
    }
  }
}

/**
 * Terima ketukan webhook pusat. Isi body tidak dipakai; tanda
 * tangan diverifikasi bila GEZYLOGIN_WEBHOOK_SECRET terisi.
 */
export function terimaKetukanSync(
  ambilDb: () => Database,
  bodyMentah: string,
  headerTandaTangan: string | null | undefined,
  cfg: GezyLoginConfig = gezyLoginConfig(),
  fetchFn: FetchFn = fetch,
): { diterima: boolean; status: number; pesan: string } {
  if (!isIntegrated(cfg)) {
    return {
      diterima: false,
      status: 403,
      pesan: "Mode mandiri: integrasi GezyLogin belum dikonfigurasi.",
    };
  }
  if (!tandaTanganKetukanValid(bodyMentah, headerTandaTangan, cfg.webhookSecret)) {
    return { diterima: false, status: 401, pesan: "Tanda tangan ketukan tidak valid." };
  }
  void cekSinkronisasiOtomatis(ambilDb, "ketukan", false, cfg, fetchFn);
  return {
    diterima: true,
    status: 202,
    pesan: "Ketukan diterima; sinkronisasi dicek di latar belakang.",
  };
}

/** Pasang penjadwal berkala + harian + cek awal. Sekali saja. */
export function mulaiSinkronisasiOtomatis(
  ambilDb: () => Database,
  cfg: GezyLoginConfig = gezyLoginConfig(),
  fetchFn: FetchFn = fetch,
): void {
  if (penjadwalAktif) return;
  if (!isIntegrated(cfg)) return; // mode mandiri: tidak ada penjadwal
  penjadwalAktif = true;
  setTimeout(
    () => void cekSinkronisasiOtomatis(ambilDb, "mulai", false, cfg, fetchFn),
    JEDA_CEK_AWAL_MS,
  ).unref?.();
  const jadwalBerkala = () => {
    const berikut = jadwalBerkalaBerikutnya(new Date());
    setTimeout(() => {
      void cekSinkronisasiOtomatis(ambilDb, "berkala", false, cfg, fetchFn);
      jadwalBerkala();
    }, Math.max(1000, berikut.getTime() - Date.now())).unref?.();
  };
  jadwalBerkala();
  const jadwalHarian = () => {
    const berikut = jadwalHarianBerikutnya(new Date());
    setTimeout(() => {
      void cekSinkronisasiOtomatis(ambilDb, "harian", true, cfg, fetchFn);
      jadwalHarian();
    }, Math.max(1000, berikut.getTime() - Date.now())).unref?.();
  };
  jadwalHarian();
}
