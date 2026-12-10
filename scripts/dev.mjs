import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const fileOption = '--provider-env=';
const args = process.argv.slice(2);
const providerEnv = args.find(arg => arg.startsWith(fileOption));
if (providerEnv) process.loadEnvFile(providerEnv.slice(fileOption.length));

const child = spawn(process.execPath, [
  require.resolve('next/dist/bin/next'), 'dev', '--hostname', '127.0.0.1',
  ...args.filter(arg => !arg.startsWith(fileOption)),
], { stdio: 'inherit' });

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.once('exit', code => { process.exitCode = code ?? 1; });
