# 🎓 GezyRaport

Aplikasi raport digital untuk **SMP Negeri 1 Punggur** — Fase 1, Fase 2, dan backup otomatis Fase 3 sudah tersedia.

Stack: **Bun + Hono + bun:sqlite** (mode WAL), satu proses. Frontend: HTML + CSS + JS vanilla (tanpa framework, tanpa CDN), diserve langsung oleh Hono dari `./public`.

## Cara menjalankan

```bash
cd gezyraport
bun install
bun run seed     # buat tabel + isi 12 mapel + akun admin (sekali saja)
bun run start    # jalan di http://localhost:3022 (atau PORT dari env)
```

| Perintah        | Kegunaan                              |
|----------------|---------------------------------------|
| `bun install`  | install dependensi (hono)             |
| `bun run seed` | inisialisasi database + data awal    |
| `bun run start`| jalankan server (default port 3022)  |

## Akun default

- Username: `admin` — Password: `admin123`

> ⚠️ **WAJIB diganti setelah deploy** (login → Pengguna → Ubah akun admin).

Akun siswa dibuat otomatis: username & password = **NIS**.

## Alur pakai (Fase 1)

1. **Admin** login → isi **Guru** (nama + NIP + akun, atau Import CSV sinkronisasi), **Kelas** (nama + wali kelas), **Siswa** (atau Import CSV sinkronisasi via NIS), atur **Penugasan Mengajar** tiap guru (mapel × kelas, atau via kolom `mapel`/`kelas` di CSV guru). Cek **Mapel** (12 mapel bawaan, urutan bisa diubah).
2. **Guru** login → **Rentang Nilai**: tetapkan rentang predikat per mapel (atau pakai bawaan). → **Input Nilai**: pilih kelas + mapel, isi nilai 0–100 per siswa (atau Unduh Template CSV → isi di Excel → Import CSV).
3. **Siswa/Ortu** login → **Raport Saya** → **Cetak / Simpan PDF** (lewat dialog print browser).

Predikat dihitung otomatis dari rentang yang ditetapkan guru; bila guru belum menetapkan, dipakai bawaan: 0–69 Kurang/Remedial, 70–79 Tercapai/Cukup, 80–89 Baik, 90–100 Amat Baik/Pengayaan.

**Tingkat per mapel:** tiap mapel punya pengaturan *Berlaku di Kelas* (7/8/9) di menu Mapel — bawaan: Prakarya hanya kelas 7 & 8, Seni Budaya hanya kelas 9, mapel lain semua tingkat. Raport dan leger hanya menampilkan mapel yang berlaku untuk tingkat kelas siswa. Penugasan mengajar baru yang lintas tingkat ditolak (di form maupun import CSV guru); penugasan dan nilai yang sudah ada tidak diubah oleh pengaturan ini.

## Alur pakai (Fase 2)

4. **Admin** → **Guru**: centang **Guru BK** bila perlu; → **Desain Raport**: isi nama sekolah, kepala sekolah + NIP, kota, periode aktif; upload gambar kop raport (PNG/JPEG ≤ 2 MB).
5. **Wali kelas** → **Catatan Wali Kelas**: isi catatan + kehadiran S/I/A per siswa (bisa lewat form atau template/import CSV).
6. **Guru BK** → **Catatan BK** | **Guru mapel** → **Catatan Guru** — masing-masing per kelas (form atau CSV).
7. Menu di beranda menyesuaikan peran guru yang login (wali/BK/pengajar).

**Beranda admin** menampilkan card rekap (jumlah guru, siswa, kelas, mapel aktif) yang diambil langsung dari database — tiap card bisa diklik menuju halamannya. Tabel **Siswa** memakai pagination 25 baris per halaman agar ringan dibuka.

**Cetak raport**: per siswa via `cetak.html?siswa=ID`, atau **sekaligus sekelas** via menu **Cetak per Kelas** (`cetak-kelas.html`) — admin memilih kelas mana saja, wali kelas otomatis kelasnya sendiri; tiap siswa ganti halaman saat diprint. Blok tanda tangan raport: 3 kolom sejajar — Orang Tua/Wali, Wali Kelas, Kepala Sekolah.

Catatan dev: link CSS memakai `?v=...` (cache-busting) — setiap mengubah `public/css/style.css`, naikkan versinya di semua halaman agar browser pengunjung memuat CSS baru.

### Format CSV catatan (import/export)

Kolom `nama` hanya referensi; pencocokan saat import memakai `nis` (harus siswa di kelas yang dipilih). Hanya kolom milik fitur itu yang diupdate:

| Fitur | Kolom CSV |
|---|---|
| BK | `nis,nama,catatan_bk` |
| Wali kelas | `nis,nama,catatan_wali,sakit,izin,alpa` |
| Guru mapel | `nis,nama,catatan_guru` |

Template CSV terisi data yang sudah tersimpan (sekaligus export). Saat import: teks kosong = hapus catatan; angka kehadiran kosong = pertahankan nilai lama; `sakit/izin/alpa` harus angka bulat ≥ 0. Baris gagal dilaporkan per baris beserta alasannya.

### Format CSV guru (import/export, halaman Kelola Guru)

Kolom: `username,nama,nip,password,is_bk,is_staf,jabatan,mapel,kelas`

- Import bersifat **sinkronisasi** via `username`: belum ada → ditambah, berubah → diperbarui, **sama persis → diabaikan** (tidak dihitung sebagai update).
- `password`: kosong = tidak diubah (guru baru: default = username). Isi untuk mereset password (dianggap perubahan).
- `is_bk`/`is_staf`: `1`/`ya`/`yes`/`true`/`y` (tak peduli kapital) = ya.
- `jabatan`: wajib diisi bila `is_staf` = ya (mis. `Kepala Sekolah`, `Waka Kurikulum`).
- `mapel`: kode mapel dipisah `;` (mis. `MTK;IPA`); `kelas`: nama kelas dipisah `;` (mis. `7A;7B`). Bila kedua kolom ada di file, kombinasinya **menggantikan** penugasan mengajar guru tersebut (kosong = hapus semua penugasan). Baris-baris dengan `username` sama digabung penugasannya (satu baris per mapel boleh). Guru BK (`is_bk=1`): kolom `kelas` = kelas yang ditangani untuk Catatan BK (di halaman Catatan BK ia hanya melihat kelas-kelas tersebut). Bila ia juga mengajar, isi kolom `mapel` seperti biasa (kode "BK" diabaikan — bukan mapel nilai). Kode/nama yang tidak dikenal membuat baris itu gagal.

## Struktur folder

```
gezyraport/
├── server.ts        # entry point: auth, API routes, static files
├── db.ts            # koneksi sqlite + pembuatan skema
├── seed.ts          # data awal (12 mapel, desain, akun admin)
├── auth.ts          # session cookie + middleware requireRole
├── util.ts          # CSV, predikat, tanggal Indonesia, periode aktif
├── routes/
│   ├── admin.ts     # CRUD user/mapel/kelas/siswa/guru, import/export CSV, desain + kop
│   ├── guru.ts      # rentang nilai, input nilai, template/import CSV
│   ├── catatan.ts   # catatan wali/BK/guru + template/import CSV (guard peran)
│   └── raport.ts    # GET /api/raport (dengan guard peran)
├── public/
│   ├── css/style.css  (termasuk @media print untuk cetak raport)
│   ├── js/common.js   # nav dinamis per peran, esc() anti-XSS, helper fetch
│   ├── login.html, index.html
│   ├── users.html, guru.html, kelas.html, siswa.html, mapel.html, desain.html (admin)
│   ├── rentang.html, nilai.html, wali.html, bk.html,
│   │   catatan-guru.html                                         (guru)
│   └── raport.html, cetak.html                                   (siswa/umum)
├── data/
│   ├── raport.db    # database sqlite (dibuat otomatis)
│   └── uploads/     # gambar kop raport (kop.png / kop.jpg)
```

## Deploy VPS

Deployment produksi saat ini memakai:

- URL: <https://raport.gezytech.web.id>
- Direktori aplikasi: `/opt/gezyraport`
- Port internal: `3022`
- Service aplikasi: `gezyraport.service`
- Bun: `/usr/local/bin/bun`

Contoh unit service yang dipakai:

```ini
[Unit]
Description=GezyRaport
After=network.target

[Service]
Type=simple
User=ubuntu
Group=ubuntu
WorkingDirectory=/opt/gezyraport
ExecStart=/usr/local/bin/bun server.ts
Environment=PORT=3022
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Lalu: `sudo systemctl daemon-reload && sudo systemctl enable --now gezyraport`.

## Judul & tempat/tanggal raport (bisa diubah admin)

**Admin** → **Desain Raport**: **Judul Laporan** (mis. `LAPORAN HASIL ASESMEN SUMATIF TENGAH SEMESTER GANJIL`), **Tempat**, dan **Tanggal** (kosongkan = pakai tanggal hari ini). Judul dan baris `Tempat, Tanggal` di halaman cetak mengikuti isian ini. Judul boleh multi-baris: tekan Enter di kotak Judul Laporan untuk baris baru — tiap baris tampil rata tengah. Di blok tanda tangan, NIP ditulis tanpa titik: `NIP 197107201997022002`.

## Leger nilai per kelas

**Admin** → **Guru**: centang **Staff** + isi **Jabatan** (mis. Kepala Sekolah, Waka Kurikulum) untuk memberi akses leger penuh. Menu **Leger Nilai** muncul untuk admin, staf, dan wali kelas (wali hanya kelasnya sendiri).

Halaman leger menampilkan matriks No/NIS/Nama × 12 mapel + rata-rata (predikat otomatis, sel diwarnai), dengan tombol **Export CSV** (`nis,nama,<kode mapel>,rata2`) dan **Cetak** (landscape).

## Yang BELUM dikerjakan

**Fase 3**:
- Arsip multi-semester

### Backup otomatis ke Telegram (aktif)

Backup memakai snapshot SQLite yang konsisten dan pemeriksaan `integrity_check`, lalu mengirim file `gezyraport-YYYYMMDDHHMMSS.db` ke chat Telegram yang dikonfigurasi. Token bot dan chat ID disimpan di `/etc/gezyraport/telegram-backup.env` pada VPS dan tidak masuk Git.

Konfigurasi dan unit systemd:

- Skrip: `scripts/backup-telegram.ts`
- Environment file: `/etc/gezyraport/telegram-backup.env` (mode `0600`)
- Service sekali jalan: `gezyraport-telegram-backup.service`
- Timer: `gezyraport-telegram-backup.timer`
- Jadwal: setiap hari pukul **01.30 WIB** (`Asia/Jakarta`), termasuk menjalankan backup yang terlewat setelah VPS kembali aktif.

Untuk instalasi baru, salin `ops/systemd/telegram-backup.env.example`, isi `TELEGRAM_BOT_TOKEN` dan `TELEGRAM_CHAT_ID`, lalu aktifkan timer:

```bash
sudo install -m 600 ops/systemd/telegram-backup.env.example /etc/gezyraport/telegram-backup.env
sudo systemctl daemon-reload
sudo systemctl enable --now gezyraport-telegram-backup.timer
```

Uji manual dan lihat hasilnya:

```bash
sudo systemctl start gezyraport-telegram-backup.service
sudo journalctl -u gezyraport-telegram-backup.service -n 20 --no-pager
```

## Integrasi SSO GezyLogin (1.1.0)

Mode mandiri adalah bawaan: env GezyLogin kosong = perilaku lama persis
(login lokal, master lokal, tanpa tombol SSO/pengalih/sinkronisasi).
Mode terintegrasi diaktifkan lewat `.env` di VPS (secret tidak pernah
lewat chat/Git):

```bash
GEZYLOGIN_BASE_URL=https://sso.contoh.web.id
GEZYLOGIN_CLIENT_ID=gezyraport
GEZYLOGIN_CLIENT_SECRET=...        # klien confidential + scope directory:read
GEZYLOGIN_WEBHOOK_SECRET=...       # opsional, verifikasi ketukan autosync
GEZYLOGIN_REDIRECT_URI=https://raport.contoh.web.id/auth/callback
GEZYLOGIN_AUTO_SYNC=0              # opsional, mematikan autosync
```

Di Panel Admin GezyLogin > Klien Aplikasi: klien `gezyraport` dijadikan
confidential, secret dibuat, callback `/auth/callback` + mulai-SSO
`/auth/sso/start` diisi domain aplikasi, scope `directory:read`
diberikan. Sesudah restart: admin membuka menu **Sinkronisasi
GezyLogin**, menjalankan **Simulasi** (baca Baris Gagal, tautkan
guru/murid yang orangnya sama lewat dropdown nama), baru **Terapkan**.
Autosync (ketukan + cek 15 menit + paksa 01.00 WIB) hanya jalan
sesudah terapkan manual pertama berhasil bersih.

Pemetaan peran: app_admin berlingkup GezyRaport → admin, guru/kepala
sekolah → guru, murid → siswa tertaut dirinya, ortu → siswa tertaut
anaknya. Admin/superadmin pusat murni masuk antrean tautan manual.
Pusat hanya menyentuh kolom identitas; flag BK/staf/jabatan, wali
kelas, ampuhan, rentang nilai, nilai/catatan, dan desain kop tetap
lokal. Saklar "Kelola pengguna & kelas lokal" dari pusat: Baca-saja
menolak mutasi master (reset sandi, nonaktifkan, dan lepas tautan SSO
tetap boleh). Bila Baris Gagal menyebut baris lokal sudah tertaut ke
akun GezyLogin lain, admin melepas tautan baris itu di menu
**Pengguna** (tombol **Lepas tautan**, konfirmasi dua langkah; sesi
pengguna itu dicabut dan tercatat di Log Aktivitas), lalu menjalankan
Terapkan Sinkronisasi lagi.
