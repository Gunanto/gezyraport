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

/** Pengalih aplikasi Gezy (hanya mode terintegrasi). */
async function buildPengalih(user) {
  if (!user || !user.terintegrasi) return;
  const bar = document.querySelector(".topbar");
  if (!bar || document.getElementById("pengalihAplikasi")) return;
  try {
    const r = await api("/api/aplikasi");
    if (!r.ok || !r.data) return;
    const apps = (r.data.apps || []).filter((a) => !a.diSini && a.href);
    if (!apps.length && !r.data.portal) return;
    const sel = document.createElement("select");
    sel.id = "pengalihAplikasi";
    sel.className = "pengalih-aplikasi";
    sel.setAttribute("aria-label", "Beralih aplikasi Gezy");
    sel.innerHTML =
      '<option value="">⇄ Aplikasi Gezy</option>' +
      (r.data.portal ? `<option value="${esc(r.data.portal)}">Portal GezyLogin</option>` : "") +
      apps.map((a) => `<option value="${esc(a.href)}">${esc(a.nama)}</option>`).join("");
    sel.addEventListener("change", () => {
      if (sel.value) location.href = sel.value;
    });
    const info = document.getElementById("userInfo");
    bar.insertBefore(sel, info || null);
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
    const keluarBtn = document.getElementById("btnLogout");
    if (keluarBtn) bar.insertBefore(tombol, keluarBtn);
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
