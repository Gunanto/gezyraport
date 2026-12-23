/* GezyRaport — utilitas bersama frontend */

const NAVS = {
  admin: [
    ["Beranda", "/"],
    ["Pengguna", "/users.html"],
    ["Guru", "/guru.html"],
    ["Kelas", "/kelas.html"],
    ["Siswa", "/siswa.html"],
    ["Mapel", "/mapel.html"],
    ["Desain Raport", "/desain.html"],
    ["Leger Nilai", "/leger.html"],
    ["Cetak per Kelas", "/cetak-kelas.html"],
    ["Backup", "/backup.html"],
    ["Log Aktivitas", "/log.html"],
  ],
  siswa: [
    ["Beranda", "/"],
    ["Raport Saya", "/raport.html"],
  ],
};

/** Menu guru disusun dinamis — hanya tampil bila relevan dengan perannya. */
function navGuru(user) {
  // Pengawas/kepsek murni (1.2.2): guru hanya-lihat cakupan semua
  // kelas — menu baca saja, tanpa Input Nilai/Rentang.
  if (user.hanya_lihat)
    return [
      ["Beranda", "/"],
      ["Leger Nilai", "/leger.html"],
      ["Cetak per Kelas", "/cetak-kelas.html"],
      ["Catatan Wali", "/wali.html"],
      ["Catatan BK", "/bk.html"],
    ];
  const items = [["Beranda", "/"]];
  if (user.punya_ajar) {
    items.push(
      ["Rentang Nilai", "/rentang.html"],
      ["Input Nilai", "/nilai.html"]
    );
  }
  if (user.wali_kelas && user.wali_kelas.length) {
    items.push(["Catatan Wali", "/wali.html"]);
    items.push(["Cetak per Kelas", "/cetak-kelas.html"]);
  }
  if (user.is_bk) items.push(["Catatan BK", "/bk.html"]);
  if (user.is_staf || (user.wali_kelas && user.wali_kelas.length))
    items.push(["Leger Nilai", "/leger.html"]);
  return items;
}

/** Daftar menu untuk seorang user (dipakai nav atas & grid beranda). */
function navItems(user) {
  if (!user) return [];
  if (user.role === "guru") return navGuru(user);
  const items = [...(NAVS[user.role] || [])];
  if (user.role === "admin" && user.terintegrasi)
    items.push(["Sinkronisasi GezyLogin", "/sinkronisasi.html"]);
  return items;
}

/** Pill penanda tautan pusat / nonaktif untuk daftar master. */
function pillPusat(row) {
  let h = "";
  if (row && row.central_user_id != null || row && row.central_class_id != null)
    h += ' <span class="pill-pusat">Tertaut pusat</span>';
  if (row && Number(row.aktif ?? 1) === 0)
    h += ' <span class="pill-nonaktif">Nonaktif</span>';
  return h;
}

/** Peluncur aplikasi model GezyCBT (1.2.3, hanya mode terintegrasi):
 *  tombol grid 44px di header membuka panel kisi 3 kolom — nama
 *  sekolah di atas, tiap aplikasi ikon + label di bawahnya, aplikasi
 *  ini berlatar menonjol + teks "Di sini" (tidak bisa diklik),
 *  tautan Portal GezyLogin di bawah panel. Ikon dari pusat: URL
 *  gambar, glyph pendek, atau huruf awal nama. Mode mandiri:
 *  peluncur disembunyikan. */
const IKON_GRID = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></svg>';
const IKON_RUMAH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 11 L12 3 L21 11"/><path d="M5 10 V21 H19 V10"/><path d="M9 21 V15 H15 V21"/></svg>';

async function buildPengalih(user) {
  if (!user || !user.terintegrasi) return;
  const bar = document.querySelector(".topbar");
  if (!bar || document.getElementById("pengalihAplikasi")) return;
  try {
    const [r, footer] = await Promise.all([
      api("/api/aplikasi"),
      fetch("/api/footer").then((x) => (x.ok ? x.json() : null)).catch(() => null),
    ]);
    if (!r.ok || !r.data) return;
    const apps = r.data.apps || [];
    if (!apps.length && !r.data.portal) return;
    const bungkus = document.createElement("span");
    bungkus.id = "pengalihAplikasi";
    bungkus.className = "pengalih-aplikasi";
    const tombol = document.createElement("button");
    tombol.type = "button";
    tombol.className = "pengalih-tombol";
    tombol.innerHTML = IKON_GRID;
    tombol.title = "Aplikasi";
    tombol.setAttribute("aria-label", "Aplikasi");
    tombol.setAttribute("aria-haspopup", "true");
    tombol.setAttribute("aria-expanded", "false");
    tombol.setAttribute("aria-controls", "pengalih-panel");
    const panel = document.createElement("div");
    panel.id = "pengalih-panel";
    panel.className = "pengalih-panel";
    panel.setAttribute("role", "menu");
    panel.setAttribute("aria-label", "Aplikasi Gezy");
    panel.hidden = true;
    const namaSekolah = footer && footer.nama_sekolah;
    if (namaSekolah) {
      const sekolah = document.createElement("p");
      sekolah.className = "pengalih-sekolah";
      sekolah.textContent = namaSekolah;
      panel.appendChild(sekolah);
    }
    const buatUbin = (a) => {
      const diSini = !!a.diSini;
      const ubin = document.createElement(diSini || !a.href ? "span" : "a");
      ubin.className = "pengalih-ubin" + (diSini ? " di-sini" : "");
      if (!diSini && a.href) ubin.href = a.href;
      if (diSini) {
        ubin.setAttribute("aria-current", "page");
        ubin.title = "Sedang dibuka";
      }
      const ik = document.createElement("span");
      ik.className = "pengalih-ikon";
      ik.setAttribute("aria-hidden", "true");
      if (a.ikon && /^https?:\/\//.test(a.ikon)) {
        const img = document.createElement("img");
        img.src = a.ikon; img.alt = ""; img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        ik.appendChild(img);
      } else if (a.ikon && [...a.ikon].length <= 4) {
        ik.textContent = a.ikon;
      } else {
        ik.textContent = ([...(a.nama || "").trim()][0] || "?").toUpperCase();
      }
      const nama = document.createElement("span");
      nama.className = "pengalih-nama";
      nama.textContent = a.nama;
      ubin.append(ik, nama);
      if (diSini) {
        const sini = document.createElement("span");
        sini.className = "pengalih-di-sini";
        sini.textContent = "Di sini";
        ubin.appendChild(sini);
      }
      return ubin;
    };
    if (apps.length) {
      const kisi = document.createElement("div");
      kisi.className = "pengalih-kisi";
      apps.forEach((a) => kisi.appendChild(buatUbin(a)));
      panel.appendChild(kisi);
    }
    if (r.data.portal) {
      const portal = document.createElement("a");
      portal.className = "pengalih-portal";
      portal.href = r.data.portal;
      portal.innerHTML = IKON_RUMAH;
      const teksPortal = document.createElement("span");
      teksPortal.textContent = "Portal GezyLogin";
      portal.appendChild(teksPortal);
      panel.appendChild(portal);
    }
    const tutup = () => {
      panel.hidden = true;
      tombol.setAttribute("aria-expanded", "false");
    };
    tombol.addEventListener("click", (e) => {
      e.stopPropagation();
      panel.hidden = !panel.hidden;
      tombol.setAttribute("aria-expanded", String(!panel.hidden));
    });
    document.addEventListener("click", (e) => {
      if (!panel.hidden && !bungkus.contains(e.target)) tutup();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !panel.hidden) { tutup(); tombol.focus(); }
    });
    bungkus.append(tombol, panel);
    const temaBtn = document.getElementById("tombol-tema");
    const info = document.getElementById("userInfo");
    if (temaBtn) bar.insertBefore(bungkus, temaBtn);
    else if (info) bar.insertBefore(bungkus, info);
    else bar.appendChild(bungkus);
  } catch (e) { /* pengalih tidak boleh menggagalkan halaman */ }
}

const ROLE_NAMES = { admin: "Admin", guru: "Guru", siswa: "Siswa/Ortu" };

/** Escape HTML — cegah XSS saat render data ke halaman. */
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (m) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[m]));
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  let data = null;
  try { data = await res.json(); } catch (e) { /* bukan JSON */ }
  return { ok: res.ok, status: res.status, data };
}

const IKON_MENU = {
  "/": "🏠", "/users.html": "👥", "/guru.html": "👨‍🏫", "/kelas.html": "🏫",
  "/siswa.html": "🧑‍🎓", "/mapel.html": "📚", "/desain.html": "🎨",
  "/leger.html": "📊", "/cetak-kelas.html": "🖨️", "/backup.html": "💾",
  "/log.html": "📋", "/sinkronisasi.html": "🔄", "/raport.html": "📄",
  "/rentang.html": "📏", "/nilai.html": "✏️", "/wali.html": "🧑‍🏫",
  "/bk.html": "🧠",
};

function buildNav(user) {
  const nav = document.getElementById("nav");
  if (!nav) return;
  const items = navItems(user);
  const here = location.pathname;
  nav.innerHTML = items
    .map(([label, href]) =>
      `<a href="${href}" class="${here === href || (href === "/" && here === "/index.html") ? "active" : ""}"><span class="ikon-menu" aria-hidden="true">${IKON_MENU[href] || "•"}</span><span class="label-menu">${esc(label)}</span></a>`
    )
    .join("");
}

/* ---- Tema gelap/terang (1.2.0): tombol ikon di header, tersimpan
 *  localStorage, awal mengikuti prefers-color-scheme (skrip anti-kedip
 *  di <head> tiap halaman). Halaman tanpa header (login) dapat tombol
 *  melayang pojok kanan atas. ---- */
function pasangTombolTema() {
  if (document.getElementById("tombol-tema")) return;
  const tombol = document.createElement("button");
  tombol.type = "button";
  tombol.id = "tombol-tema";
  tombol.className = "btn small tombol-tema";
  const segarkan = () => {
    const gelap = document.documentElement.dataset.theme === "dark";
    tombol.textContent = gelap ? "☀️" : "🌙";
    tombol.title = gelap ? "Mode terang" : "Mode gelap";
    tombol.setAttribute("aria-label", tombol.title);
    tombol.setAttribute("aria-pressed", String(gelap));
  };
  tombol.addEventListener("click", () => {
    const gelap = document.documentElement.dataset.theme === "dark";
    if (gelap) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = "dark";
    try { localStorage.setItem("gezyraport-tema", gelap ? "terang" : "gelap"); } catch (e) { /* abaikan */ }
    segarkan();
  });
  segarkan();
  const bar = document.querySelector(".topbar");
  if (bar) {
    const infoPengguna = document.getElementById("userInfo");
    const keluarBtn = document.getElementById("btnLogout");
    if (infoPengguna) bar.insertBefore(tombol, infoPengguna);
    else if (keluarBtn) bar.insertBefore(tombol, keluarBtn);
    else bar.appendChild(tombol);
  } else {
    tombol.classList.add("tombol-tema-melayang");
    document.body.appendChild(tombol);
  }
}
pasangTombolTema();

async function requireLogin(roles) {
  const r = await api("/api/me");
  if (!r.ok) {
    location.href = "/login.html";
    return null;
  }
  const user = r.data.user;
  if (roles && !roles.includes(user.role)) {
    location.href = "/";
    return null;
  }
  const info = document.getElementById("userInfo");
  if (info) {
    const nama = user.guru_nama || user.siswa_nama || user.username;
    info.textContent = `${nama} (${ROLE_NAMES[user.role] || user.role})`;
    if (user.hanya_lihat) {
      const label = document.createElement("span");
      label.className = "pill-pusat label-hanya-lihat";
      label.textContent = "Hanya lihat";
      label.title = "Pengawas/kepala sekolah: bisa melihat semua data, tidak bisa mengubahnya";
      info.append(" ", label);
    }
  }
  pasangMenuAkun(user);
  if (user.hanya_lihat) terapkanHanyaLihat();
  buildNav(user);
  buildPengalih(user);
  const btn = document.getElementById("btnLogout");
  if (btn) btn.onclick = logout;
  return user;
}

/* ---- Hanya-lihat (1.2.2): sembunyikan tombol aksi + kunci isian.
 * Penegakan sebenarnya di server (middleware mutasi); ini supaya
 * tidak ada tombol yang berujung error membingungkan. Baris yang
 * dirender belakangan ikut dikunci lewat MutationObserver. ---- */
function terapkanHanyaLihat() {
  const kunci = () => {
    for (const id of ["btnSimpan", "btnImport", "btnDefault", "fileCsv"]) {
      const el = document.getElementById(id);
      if (el) el.classList.add("hidden");
    }
    document
      .querySelectorAll(".nilai-input, .catatan-input, .hadir-input")
      .forEach((el) => { el.readOnly = true; });
  };
  kunci();
  if (window.MutationObserver && document.body)
    new MutationObserver(kunci).observe(document.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["class"],
    });
}

/* ---- Foto pusat + menu akun header (1.2.4) ----
   Bulatan kanan header: salinan foto GezyLogin menggantikan
   inisial nama; belum ada foto/gagal dimuat tampil inisial.
   Klik membuka menu akun (nama, peran, Keluar). */
function pasangMenuAkun(user) {
  const topbar = document.querySelector(".topbar");
  if (!topbar || document.getElementById("menu-akun")) return;
  const nama = user.nama_tampil || user.guru_nama || user.siswa_nama || user.username || "";
  const bungkus = document.createElement("span");
  bungkus.id = "menu-akun";
  bungkus.className = "menu-akun";
  const tombol = document.createElement("button");
  tombol.type = "button";
  tombol.className = "avatar-akun";
  tombol.title = nama ? "Akun " + nama : "Akun";
  tombol.setAttribute("aria-label", tombol.title);
  tombol.setAttribute("aria-haspopup", "true");
  tombol.setAttribute("aria-expanded", "false");
  tombol.setAttribute("aria-controls", "menu-akun-panel");
  const inisial = document.createElement("span");
  inisial.className = "avatar-inisial";
  inisial.textContent = user.inisial || "?";
  inisial.setAttribute("aria-hidden", "true");
  tombol.appendChild(inisial);
  if (user.foto_url) {
    const img = document.createElement("img");
    img.className = "avatar-foto";
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("load", () => { inisial.style.display = "none"; });
    img.addEventListener("error", () => {
      img.remove();
      inisial.style.display = "";
    });
    img.src = user.foto_url;
    tombol.appendChild(img);
  }
  const panel = document.createElement("div");
  panel.id = "menu-akun-panel";
  panel.className = "menu-akun-panel";
  panel.setAttribute("role", "menu");
  panel.setAttribute("aria-label", "Menu akun");
  panel.hidden = true;
  const judul = document.createElement("p");
  judul.className = "menu-akun-nama";
  judul.textContent = nama;
  const sub = document.createElement("p");
  sub.className = "menu-akun-sub";
  sub.textContent = user.username + " (" + (ROLE_NAMES[user.role] || user.role) + ")" + (user.hanya_lihat ? " · Hanya lihat" : "");
  const btnKeluar = document.createElement("button");
  btnKeluar.type = "button";
  btnKeluar.className = "menu-akun-keluar";
  btnKeluar.textContent = "Keluar";
  btnKeluar.addEventListener("click", () => logout());
  panel.append(judul, sub, btnKeluar);
  const tutup = () => {
    panel.hidden = true;
    tombol.setAttribute("aria-expanded", "false");
  };
  tombol.addEventListener("click", (e) => {
    e.stopPropagation();
    panel.hidden = !panel.hidden;
    tombol.setAttribute("aria-expanded", String(!panel.hidden));
  });
  document.addEventListener("click", (e) => {
    if (!panel.hidden && !bungkus.contains(e.target)) tutup();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) { tutup(); tombol.focus(); }
  });
  bungkus.append(tombol, panel);
  const keluarBtn = document.getElementById("btnLogout");
  if (keluarBtn) topbar.insertBefore(bungkus, keluarBtn);
  else topbar.appendChild(bungkus);
}

async function logout() {
  await fetch("/api/logout", { method: "POST" });
  location.href = "/login.html";
}

function showMsg(elId, text, kind = "error") {
  const el = document.getElementById(elId);
  if (!el) return;
  el.className = "alert " + kind;
  el.textContent = text;
  el.classList.remove("hidden");
}

function hideMsg(elId) {
  const el = document.getElementById(elId);
  if (el) el.classList.add("hidden");
}

async function confirmHapus(pesan) {
  return confirm(pesan || "Yakin ingin menghapus data ini?");
}

/** Footer global — otomatis disuntik ke semua halaman, plus nama sekolah
 *  di header dan di subjudul login. Teks dibaca dari server (/api/footer,
 *  publik tanpa login, diubah admin lewat Desain Raport); kalau gagal
 *  dimuat, pakai teks bawaan lama. Teks di-escape supaya tidak bisa
 *  disisipi HTML, kecuali PakGun tetap ditebalkan. */
async function buildFooter() {
  let baris1 = "© 2026 GezyTech App · Dikembangkan oleh PakGun";
  let baris2 = "GezyRaport — SMP Negeri 1 Punggur";
  let namaSekolah = "";
  let versi = "";
  try {
    const r = await fetch("/api/footer");
    if (r.ok) {
      const d = await r.json();
      if (d.footer_baris1) baris1 = d.footer_baris1;
      if (d.footer_baris2) baris2 = d.footer_baris2;
      if (d.nama_sekolah) namaSekolah = d.nama_sekolah;
      if (d.versi) versi = d.versi;
    }
  } catch (e) { /* pakai bawaan */ }
  // Nama sekolah ikut setting admin — di header semua halaman dan di login.
  if (namaSekolah) {
    const kecil = document.querySelector(".brand small");
    if (kecil) kecil.textContent = namaSekolah;
    const sub = document.querySelector(".login-card .sub");
    if (sub) sub.innerHTML = "Aplikasi Raport Digital<br>" + esc(namaSekolah);
  }
  if (document.body.classList.contains("no-footer")) return;
  if (document.querySelector(".global-footer")) return;
  const el = document.createElement("footer");
  el.className = "global-footer";
  const sub = [baris2, versi ? "Versi " + versi : ""].filter(Boolean).join(" · ");
  el.innerHTML =
    "<div>" + esc(baris1).replace(/PakGun/g, "<b>PakGun</b>") + "</div>" +
    (sub ? '<div class="foot-sub">' + esc(sub) + "</div>" : "");
  document.body.appendChild(el);
}
buildFooter();

/* ---- Tombol mata lihat/sembunyikan kata sandi (semua field password) ---- */
const IKON_MATA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
const IKON_MATA_CORET = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12A3 3 0 1 1 9.88 9.88"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';

function pasangTombolMata(root) {
  const scope = root && root.querySelectorAll ? root : document;
  const inputs = [];
  if (scope.matches && scope.matches('input[type="password"]:not([data-tombol-mata])')) inputs.push(scope);
  scope.querySelectorAll('input[type="password"]:not([data-tombol-mata])').forEach((i) => inputs.push(i));
  inputs.forEach((input) => {
    if (!input.parentNode || input.dataset.tombolMata) return;
    input.dataset.tombolMata = "1";
    const bungkus = document.createElement("span");
    bungkus.className = "pw-wrap";
    input.parentNode.insertBefore(bungkus, input);
    bungkus.appendChild(input);
    const tombol = document.createElement("button");
    tombol.type = "button";
    tombol.className = "pw-toggle";
    tombol.setAttribute("aria-label", "Tampilkan kata sandi");
    tombol.setAttribute("aria-pressed", "false");
    tombol.title = "Tampilkan kata sandi";
    tombol.innerHTML = IKON_MATA;
    // Jangan rebut fokus dari field saat tombol ditekan.
    tombol.addEventListener("mousedown", (e) => e.preventDefault());
    tombol.addEventListener("click", (e) => {
      e.preventDefault();
      const tampil = input.type === "password";
      const mulai = input.selectionStart;
      const akhir = input.selectionEnd;
      input.type = tampil ? "text" : "password";
      tombol.innerHTML = tampil ? IKON_MATA_CORET : IKON_MATA;
      const label = tampil ? "Sembunyikan kata sandi" : "Tampilkan kata sandi";
      tombol.setAttribute("aria-label", label);
      tombol.setAttribute("aria-pressed", String(tampil));
      tombol.title = label;
      input.focus({ preventScroll: true });
      if (mulai !== null && akhir !== null) {
        try { input.setSelectionRange(mulai, akhir); } catch { /* abaikan */ }
      }
    });
    bungkus.appendChild(tombol);
  });
}

pasangTombolMata(document);
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => pasangTombolMata(document));
}
// Field password yang ditambahkan belakangan (render dinamis) ikut diberi mata.
if (window.MutationObserver && document.body) {
  new MutationObserver((mutations) => {
    mutations.forEach((m) => m.addedNodes.forEach((n) => {
      if (n.nodeType === 1) pasangTombolMata(n);
    }));
  }).observe(document.body, { childList: true, subtree: true });
}
