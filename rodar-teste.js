const fs = require('node:fs/promises');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const RESULT_PATH = path.join(__dirname, 'resultado.csv');
const API_URL = 'http://localhost:3000/api/analisar-residuo';
const PAUSA_ENTRE_FOTOS_MS = 8_000;
const ESPERA_REPETICAO_MS = [3_000, 6_000];
const TIMEOUT_REQUISICAO_MS = 120_000;

function parseCsvLine(line) {
  const fields = [];
  let value = '';
  let insideQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];

    if (character === '"' && line[index + 1] === '"') {
      value += '"';
      index += 1;
    } else if (character === '"') {
      insideQuotes = !insideQuotes;
    } else if (character === ',' && !insideQuotes) {
      fields.push(value);
      value = '';
    } else {
      value += character;
    }
  }

  if (insideQuotes) {
    throw new Error('O gabarito.csv contém aspas sem fechamento.');
  }

  fields.push(value);
  return fields;
}

function escapeCsv(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function findSampleDirectory(requestedDirectory) {
  const candidates = requestedDirectory
    ? [path.resolve(process.cwd(), requestedDirectory)]
    : [path.join(ROOT, 'testes', 'amostra'), path.join(ROOT, 'amostra', 'amostra')];

  for (const candidate of candidates) {
    try {
      await fs.access(path.join(candidate, 'gabarito.csv'));
      return candidate;
    } catch {
      continue;
    }
  }

  throw new Error(
    'Não encontrei gabarito.csv. Extraia a amostra em testes/amostra ou passe o diretório como argumento.',
  );
}

async function readManifest(directory) {
  const contents = await fs.readFile(path.join(directory, 'gabarito.csv'), 'utf8');
  const lines = contents.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim());
  const headers = parseCsvLine(lines.shift() ?? '');
  const fileColumn = headers.indexOf('arquivo');
  const expectedColumn = headers.indexOf('material_esperado');

  if (fileColumn === -1 || expectedColumn === -1) {
    throw new Error('O gabarito.csv precisa conter arquivo e material_esperado.');
  }

  return lines.map((line) => {
    const fields = parseCsvLine(line);
    const file = fields[fileColumn];
    const expected = fields[expectedColumn]?.trim().toLocaleLowerCase('pt-BR');

    if (!file || !['vidro', 'metal'].includes(expected)) {
      throw new Error(`Linha inválida no gabarito.csv: ${line}`);
    }

    return { file, expected };
  });
}

async function analyzeImage(directory, file) {
  const image = await fs.readFile(path.join(directory, file));

  for (let attempt = 0; attempt <= ESPERA_REPETICAO_MS.length; attempt += 1) {
    const form = new FormData();
    form.append('foto', new Blob([image], { type: 'image/jpeg' }), file);

    let response;
    let body;
    try {
      response = await fetch(API_URL, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(TIMEOUT_REQUISICAO_MS),
      });
      body = await response.json();
    } catch (error) {
      return {
        status: 'erro',
        reply: error.name === 'TimeoutError' ? 'Timeout ao chamar a API' : error.message,
        confidence: '',
      };
    }

    if (response.status === 503 && attempt < ESPERA_REPETICAO_MS.length) {
      await delay(ESPERA_REPETICAO_MS[attempt]);
      continue;
    }

    if (response.status === 429) {
      return { status: 429, reply: body.erro || 'Limite de uso atingido', confidence: '' };
    }

    if (!response.ok) {
      return {
        status: response.status,
        reply: body.erro || 'Falha ao analisar a imagem.',
        confidence: '',
      };
    }

    return {
      status: response.status,
      reply: body.material || 'resposta sem material',
      confidence: body.confianca || '',
    };
  }
}

async function saveResults(results) {
  const headers = ['arquivo', 'material_esperado', 'resposta', 'confianca', 'acertou', 'status'];
  const lines = [
    headers.join(','),
    ...results.map((result) =>
      headers.map((header) => escapeCsv(result[header])).join(','),
    ),
  ];

  await fs.mkdir(__dirname, { recursive: true });
  await fs.writeFile(RESULT_PATH, `${lines.join('\r\n')}\r\n`, 'utf8');
}

async function main() {
  const checkOnly = process.argv[2] === '--check';
  const requestedDirectory = checkOnly ? process.argv[3] : process.argv[2];
  const sampleDirectory = await findSampleDirectory(requestedDirectory);
  const manifest = await readManifest(sampleDirectory);

  if (manifest.length === 0) {
    throw new Error('O gabarito.csv não contém fotos para testar.');
  }

  if (checkOnly) {
    for (const { file } of manifest) {
      await fs.access(path.join(sampleDirectory, file));
    }
    console.log(`Amostra válida: ${manifest.length} imagens em ${sampleDirectory}`);
    return;
  }

  const results = [];

  for (const [index, entry] of manifest.entries()) {
    const imagePath = path.join(sampleDirectory, entry.file);
    try {
      await fs.access(imagePath);
    } catch {
      throw new Error(`Imagem não encontrada: ${imagePath}`);
    }

    const analysis = await analyzeImage(sampleDirectory, entry.file);
    const result = {
      arquivo: entry.file,
      material_esperado: entry.expected,
      resposta: analysis.reply,
      confianca: analysis.confidence,
      acertou: analysis.status === 200
        ? (analysis.reply === entry.expected ? 'sim' : 'não')
        : 'N/A',
      status: analysis.status,
    };
    results.push(result);

    if (analysis.status === 429) {
      for (const remaining of manifest.slice(index + 1)) {
        results.push({
          arquivo: remaining.file,
          material_esperado: remaining.expected,
          resposta: 'Não executado: limite de uso atingido',
          confianca: '',
          acertou: 'N/A',
          status: 'não executado',
        });
      }
      break;
    }

    if (index < manifest.length - 1) {
      await delay(PAUSA_ENTRE_FOTOS_MS);
    }
  }

  await saveResults(results);

  const completed = results.filter((result) => result.status === 200);
  const correct = completed.filter((result) => result.acertou === 'sim').length;
  const rate = completed.length ? ((correct / completed.length) * 100).toFixed(1) : '0.0';

  console.log('\nArquivo\tEsperado\tResposta\tConfiança\tAcertou');
  for (const result of results) {
    console.log(
      `${result.arquivo}\t${result.material_esperado}\t${result.resposta}\t${result.confianca}\t${result.acertou}`,
    );
  }
  console.log(`\nTaxa de acerto: ${correct}/${completed.length} respostas válidas (${rate}%).`);
  console.log(`Fotos no gabarito: ${manifest.length}; resultados salvos em ${RESULT_PATH}`);
}

main().catch((error) => {
  console.error(`Erro ao executar o teste: ${error.message}`);
  process.exitCode = 1;
});
