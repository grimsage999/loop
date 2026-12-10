// Reusable emulator-presence guard for Loop test suites.
// Throws an actionable error when the Firestore emulator is not running,
// so bare `bun test` cannot silently skip emulator-dependent suites.
import { connect } from 'node:net';

export async function assertEmulatorAvailable(port = 8080, label = 'Firestore emulator') {
  const ok = await new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
    setTimeout(() => { socket.destroy(); resolve(false); }, 1500);
  });
  if (!ok) {
    throw new Error(
      `\n[loop-tests] ${label} is not reachable on 127.0.0.1:${port}.\n` +
      'These tests require emulator-backed Firestore/Auth.\n' +
      'Run them via: bun run test:rules / test:multiuser / test:emulator\n' +
      '(they start the emulators with an explicit emulator-only project target).\n'
    );
  }
}
