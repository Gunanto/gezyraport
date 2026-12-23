// Rombak UI/UX 1.2.0 (pola GezyDafnil 1.2.0): sidebar kiri + header +
// footer fixed, tema gelap/terang ikon tersimpan, HP bar ikon bawah.
// Tes menjaga semua halaman ikut pola yang sama.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PUB = join(import.meta.dir, "..", "public");
const halaman = readdirSync(PUB).filter((f) => f.endsWith(".html"));
const css = readFileSync(join(PUB, "css", "style.css"), "utf8");
const common = readFileSync(join(PUB, "js", "common.js"), "utf8");

describe("rombak UI 1.2.0", () => {
  test("19 halaman: skrip anti-kedip tema + aset berversi baru", () => {
    expect(halaman.length).toBe(19);
    for (const f of halaman) {
      const s = readFileSync(join(PUB, f), "utf8");
      expect(s, f).toContain('localStorage.getItem("gezyraport-tema")');
      expect(s, f).toContain("prefers-color-scheme: dark");
      expect(s, f).toContain("/css/style.css?v=20261223b");
      expect(s, f).toContain("/js/common.js?v=20261223b");
      expect(s, f).toContain('rel="icon"');
    }
  });

  test("CSS: sidebar/header/footer fixed ≥769px, bar ikon bawah ≤768px", () => {
    expect(css).toContain("@media(min-width:769px)");
    expect(css).toContain(".topbar nav{position:fixed;left:0;top:56px;bottom:0");
    expect(css).toContain(".global-footer{position:fixed;left:var(--sidebar-lebar)");
    expect(css).toContain("max-width:1240px");
    // konten terpusat di ruang sesudah sidebar, bukan mepet kiri
    expect(css).toContain("body:has(.topbar){padding-left:var(--sidebar-lebar)}");
    expect(css).toContain(".container{margin:76px auto 88px");
    expect(css).toContain("@media(max-width:768px)");
    expect(css).toContain("bottom:0;background:var(--sidebar-bg)");
    expect(css).toContain("flex-direction:column;align-items:center");
    expect(css).toContain('html[data-theme="dark"]');
    expect(css).toContain(".form-grid{grid-template-columns:1fr 1fr");
    expect(css).toContain(".form-grid{grid-template-columns:1fr}");
  });

  test("common.js: tombol tema 🌙/☀️ tersimpan + ikon menu + footer Versi", () => {
    expect(common).toContain("pasangTombolTema");
    expect(common).toContain('localStorage.setItem("gezyraport-tema"');
    expect(common).toContain('"☀️" : "🌙"');
    expect(common).toContain("IKON_MENU");
    expect(common).toContain('class="ikon-menu"');
    expect(common).toContain('"Versi " + versi');
    // fungsi lama utuh: pengalih aplikasi + tombol mata
    expect(common).toContain("buildPengalih");
    expect(common).toContain("pasangTombolMata");
  });
});

// Peluncur aplikasi model GezyCBT (1.2.3): panel kisi 3 kolom,
// bukan <select> lama; penanda "Di sini" + Portal di bawah panel.
describe("peluncur aplikasi 1.2.3", () => {
  test("panel grid 3 kolom + ubin ikon/label + Di sini + Portal bawah", () => {
    expect(css).toContain("grid-template-columns: repeat(3, 1fr)");
    expect(css).toContain("width: min(320px, calc(100vw - 24px))");
    expect(css).toContain(".pengalih-ubin.di-sini");
    expect(common).toContain('"Di sini"');
    expect(common).toContain('"Portal GezyLogin"');
    expect(common).toContain("pengalih-sekolah");
    expect(common).not.toContain("⇄ Aplikasi Gezy");
  });
});
