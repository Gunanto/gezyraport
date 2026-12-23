// Favicon keluarga GezyTech (1.1.1): berkas ada, warna khas GezyRaport,
// dan semua halaman statis merujuknya (head tidak bersama, jadi dijaga
// tes ini supaya halaman baru tidak lupa).
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_VERSION } from "../lib/version";

const root = join(import.meta.dir, "..");

describe("favicon GezyRaport", () => {
  test("versi 1.2.2 sinkron package.json", () => {
    expect(APP_VERSION).toBe("1.2.2");
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.version).toBe(APP_VERSION);
  });

  test("public/favicon.svg kotak membulat merah simbol dokumen centang", () => {
    const svg = readFileSync(join(root, "public", "favicon.svg"), "utf8");
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).toContain('fill="#e11d48"');
    expect(svg).toContain('stroke="#ffffff"');
  });

  test("semua halaman statis merujuk favicon", () => {
    const pages = readdirSync(join(root, "public")).filter((f) =>
      f.endsWith(".html"),
    );
    expect(pages.length).toBeGreaterThan(0);
    for (const page of pages) {
      const html = readFileSync(join(root, "public", page), "utf8");
      expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg');
    }
  });
});
