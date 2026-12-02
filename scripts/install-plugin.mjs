import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const targetDir =
  process.env.CLAUDE_BRIDGE_PLUGIN_DIR ??
  path.join(os.homedir(), ".gemini", "config", "plugins", "claude-bridge");

function ensureBuilt() {
  const serverJs = path.join(repoRoot, "dist", "server.js");
  const consoleHtml = path.join(repoRoot, "dist", "ui", "console.html");
  if (!fs.existsSync(serverJs) || !fs.existsSync(consoleHtml)) {
    throw new Error(
      "Build artifacts missing. Run 'npm run build' before running install-plugin.",
    );
  }
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
      if (entry.name.endsWith(".sh")) {
        fs.chmodSync(destPath, 0o755);
      }
    }
  }
}

function main() {
  ensureBuilt();

  // Clean previous plugin subdirectories to avoid stale assets across reinstalls
  for (const dir of ["dist", "skills", "assets", "hooks"]) {
    fs.rmSync(path.join(targetDir, dir), { recursive: true, force: true });
  }
  fs.mkdirSync(targetDir, { recursive: true });

  copyDirRecursive(path.join(repoRoot, "dist"), path.join(targetDir, "dist"));
  fs.copyFileSync(
    path.join(repoRoot, "plugin", "plugin.json"),
    path.join(targetDir, "plugin.json"),
  );
  fs.copyFileSync(
    path.join(repoRoot, "plugin", "mcp_config.json"),
    path.join(targetDir, "mcp_config.json"),
  );
  copyDirRecursive(path.join(repoRoot, "plugin", "skills"), path.join(targetDir, "skills"));
  copyDirRecursive(path.join(repoRoot, "plugin", "assets"), path.join(targetDir, "assets"));
  copyDirRecursive(path.join(repoRoot, "plugin", "hooks"), path.join(targetDir, "hooks"));

  console.log(`Installed claude-bridge plugin to: ${targetDir}`);
}

main();
