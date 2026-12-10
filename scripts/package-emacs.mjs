import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function buildTarHeader(name, size, mode) {
  const buf = Buffer.alloc(512, 0);
  let headerName = name;
  let prefix = "";
  if (Buffer.byteLength(name, "utf8") > 100) {
    const idx = name.lastIndexOf("/", 155);
    if (idx > 0 && Buffer.byteLength(name.slice(idx + 1), "utf8") <= 100) {
      prefix = name.slice(0, idx);
      headerName = name.slice(idx + 1);
    } else {
      throw new Error(`Tar entry path too long: ${name}`);
    }
  }
  buf.write(headerName, 0, 100, "utf8");
  buf.write(mode.toString(8).padStart(7, "0") + "\0", 100, 8, "ascii");
  buf.write("0000000\0", 108, 8, "ascii");
  buf.write("0000000\0", 116, 8, "ascii");
  buf.write(size.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  buf.write("00000000000\0", 136, 12, "ascii");
  buf.fill(0x20, 148, 156);
  buf.write("0", 156, 1, "ascii");
  buf.write("ustar\0", 257, 6, "ascii");
  buf.write("00", 263, 2, "ascii");
  if (prefix) buf.write(prefix, 345, 155, "utf8");

  let sum = 0;
  for (let i = 0; i < 512; i++) sum += buf[i];
  buf.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return buf;
}

export function packageEmacs({ rootDir = ROOT } = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
  const version = pkg.version;
  const distDir = path.join(rootDir, "dist");
  fs.mkdirSync(distDir, { recursive: true });

  const emacsDir = path.join(rootDir, "integrations", "emacs");
  const licensePath = fs.existsSync(path.join(rootDir, "LICENSE"))
    ? path.join(rootDir, "LICENSE")
    : path.join(rootDir, "packages", "mdl-repl", "LICENSE");
  const entries = [
    { rel: "LICENSE", abs: licensePath, mode: 0o644 },
    { rel: "Makefile", abs: path.join(emacsDir, "Makefile"), mode: 0o644 },
    { rel: "README.md", abs: path.join(emacsDir, "README.md"), mode: 0o644 },
    { rel: "inferior-mdl-mode.el", abs: path.join(emacsDir, "inferior-mdl-mode.el"), mode: 0o644 },
    { rel: "mdl-mode.el", abs: path.join(emacsDir, "mdl-mode.el"), mode: 0o644 },
  ];

  const testsDir = path.join(emacsDir, "tests");
  for (const name of fs.readdirSync(testsDir).sort()) {
    if (!name.endsWith(".el")) continue;
    entries.push({
      rel: `tests/${name}`,
      abs: path.join(testsDir, name),
      mode: 0o644,
    });
  }

  entries.sort((a, b) => a.rel.localeCompare(b.rel));
  const prefixDir = `mdl-emacs-${version}`;
  const chunks = [];
  for (const entry of entries) {
    const data = fs.readFileSync(entry.abs);
    chunks.push(buildTarHeader(`${prefixDir}/${entry.rel}`, data.length, entry.mode));
    chunks.push(data);
    const rem = data.length % 512;
    if (rem !== 0) {
      chunks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));

  const tgz = zlib.gzipSync(Buffer.concat(chunks), { level: 9 });
  const outName = `mdl-emacs-${version}.tar.gz`;
  const outPath = path.join(distDir, outName);
  fs.writeFileSync(outPath, tgz);
  return outPath;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outPath = packageEmacs();
  console.log(`[package-emacs] Created ${path.relative(ROOT, outPath)}`);
}
