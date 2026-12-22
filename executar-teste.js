const { spawn } = require('node:child_process');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const API_READY_MESSAGE = 'API em http://localhost:3000';
const STARTUP_TIMEOUT_MS = 15_000;

function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      stdio: 'inherit',
      ...options,
    });

    child.once('error', reject);
    child.once('close', (code, signal) => {
      resolve({ code: code ?? (signal ? 1 : 0), signal });
    });
  });
}

function startApi() {
  const child = spawn(
    process.execPath,
    ['--env-file=.env', 'server.js'],
    {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );

  let output = '';
  let started = false;
  let settled = false;

  const startup = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('A API não iniciou dentro do tempo esperado.'));
    }, STARTUP_TIMEOUT_MS);

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      process.stdout.write(text);
      output += text;

      if (!started && output.includes(API_READY_MESSAGE)) {
        started = true;
        settled = true;
        clearTimeout(timeout);
        resolve();
      }

      if (output.length > 4_096) {
        output = output.slice(-2_048);
      }
    });

    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(error);
    });

    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(new Error(`A API encerrou antes de iniciar (código ${code ?? 'desconhecido'}).`));
    });
  });

  return { child, startup };
}

async function main() {
  const api = startApi();
  let exitCode = 1;

  try {
    await api.startup;
    console.log('\nAPI pronta. Iniciando teste das imagens...\n');
    const result = await runProcess(process.execPath, ['testes/rodar-teste.js']);
    exitCode = result.code;
  } finally {
    if (api.child.exitCode === null && api.child.signalCode === null) {
      api.child.kill();
      await new Promise((resolve) => api.child.once('close', resolve));
    }
  }

  process.exitCode = exitCode;
}

main().catch((error) => {
  console.error(`Não foi possível iniciar o teste: ${error.message}`);
  process.exitCode = 1;
});
