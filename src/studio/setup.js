import { runProcess } from "./spawn.js";

const TIMEOUT_MS = 15000;

// Reports whether each CLI is installed and signed in. Never throws; it only reads status.
export async function checkSetup({ claudeBin, codexBin, run = runProcess }) {
  const exec = (cmd, args) => run({ cmd, args, timeoutMs: TIMEOUT_MS });

  async function claude() {
    if ((await exec(claudeBin, ["--version"])).code !== 0) return { installed: false, signedIn: false };
    const auth = await exec(claudeBin, ["auth", "status"]);
    let signedIn = false;
    try {
      signedIn = JSON.parse(auth.stdout).loggedIn === true;
    } catch {
      signedIn = false;
    }
    return { installed: true, signedIn };
  }

  async function codex() {
    if ((await exec(codexBin, ["--version"])).code !== 0) return { installed: false, signedIn: false };
    return { installed: true, signedIn: (await exec(codexBin, ["login", "status"])).code === 0 };
  }

  const [c, x] = await Promise.all([claude(), codex()]);
  return { claude: c, codex: x };
}
