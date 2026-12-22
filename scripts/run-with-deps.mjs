// Run integration tests with PINEVIM_REQUIRE_DEPS=1 so missing tmux/nvim
// fails the run instead of skipping (CI and release validation).
// npm is a .cmd shim on Windows, which spawn() cannot exec directly.
import { spawn } from "node:child_process";

const npm =
  process.platform === "win32"
    ? { cmd: "cmd.exe", args: ["/c", "npm", "run", "test:integration"] }
    : { cmd: "npm", args: ["run", "test:integration"] };
const child = spawn(npm.cmd, npm.args, {
  stdio: "inherit",
  env: { ...process.env, PINEVIM_REQUIRE_DEPS: "1" },
  shell: false,
});
child.on("exit", (code) => process.exit(code ?? 1));
child.on("error", () => process.exit(1));
