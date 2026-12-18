// Helper dos testes de CLI do portão e dos outros scripts com API (não é arquivo de teste: não termina em .test.mjs).
// Roda o autorizar.mjs (ou outro script, por rodarScript) de verdade num processo filho, com um GitHub falso em
// 127.0.0.1 (GITHUB_API_URL) e um ambiente limpo. Na CI do GitHub o runner define GITHUB_TRIGGERING_ACTOR, GITHUB_RUN_ATTEMPT e companhia; no Mac, não. Sem a
// limpeza, um teste passaria aqui e quebraria lá (ou o contrário).

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG, REPOSITORIO } from './fixtures.mjs';

export const SCRIPT_DECIDIR = fileURLToPath(new URL('../autorizar.mjs', import.meta.url));

/**
 * Variáveis que o filho nunca herda do processo pai. Toda variável que um script do portão (autorizar, preparar-claude,
 * lib, config, contexto, montar-args) passar a ler entra aqui ou cai num dos PREFIXOS_LIMPOS: o teste de varredura do
 * autorizar.test.mjs confere.
 */
export const LIMPAR = Object.freeze([
  'GITHUB_EVENT_PATH', 'GITHUB_EVENT_NAME', 'GITHUB_ACTOR', 'GITHUB_TRIGGERING_ACTOR', 'GITHUB_RUN_ATTEMPT',
  'GITHUB_RUN_ID', 'GITHUB_TOKEN', 'ESTEIRA_TOKEN', 'GITHUB_API_URL', 'GITHUB_SERVER_URL', 'GITHUB_REPOSITORY',
  'GITHUB_OUTPUT', 'GITHUB_STEP_SUMMARY', 'NODE_TEST_CONTEXT', 'NODE_OPTIONS',
  'CHAMADOR', 'WORKFLOW_REF', 'CREDENCIAL', 'CHAVE_APP', 'ESTEIRA_DESLIGADA', 'ESTEIRA_CONFIG',
  'ISSUE', 'MODELO', 'NUCLEO', 'PROPOSTA_HASH', 'RODADA', 'RUNNER_TEMP', 'SHA',
  'BRANCH', 'BASE', 'ONDE', 'PR', 'RUN_ID',
]);

/**
 * Prefixos que o filho também nunca herda: tudo o que o runner do GitHub define (GITHUB_, RUNNER_), o git de um gancho
 * (GIT_DIR, GIT_INDEX_FILE, GIT_CONFIG_*) e a esteira. Pega o nome que alguém esquecer de pôr na lista.
 */
export const PREFIXOS_LIMPOS = Object.freeze(['GITHUB_', 'RUNNER_', 'GIT_', 'ESTEIRA_']);

/** O filho nunca herda esta variável? */
export function vaiLimpo(nome) {
  return LIMPAR.includes(nome) || PREFIXOS_LIMPOS.some((prefixo) => nome.startsWith(prefixo));
}

/** Token de mentira do GitHub falso: o lib exige um token, e o servidor não confere. */
export const TOKEN_DE_TESTE = 'token-de-teste';

/**
 * O ambiente do filho: o do pai sem nada de LIMPAR nem dos PREFIXOS_LIMPOS, mais o que o teste pede. Puro, para o teste
 * do vazamento.
 */
export function montarAmbiente(pai, extra = {}) {
  const ambiente = { ...pai };
  for (const nome of Object.keys(ambiente)) if (vaiLimpo(nome)) delete ambiente[nome];
  for (const [nome, valor] of Object.entries(extra)) {
    if (valor === undefined || valor === null) delete ambiente[nome];
    else ambiente[nome] = String(valor);
  }
  return ambiente;
}

/**
 * Variáveis para o git dos testes não ler a config do Mac nem a do runner (core.precomposeunicode, core.ignorecase,
 * init.templateDir...): HOME e XDG_CONFIG_HOME numa pasta sem config, e sem a config do sistema.
 */
export const gitSemConfig = (casa) => ({ HOME: casa, XDG_CONFIG_HOME: casa, GIT_CONFIG_NOSYSTEM: '1' });

/**
 * Faz de `pasta` um repositório git com um commit de tudo o que estiver nela, mais `arquivos`:
 * { caminho: texto | Buffer | { link: destino } }. Devolve o HEAD. `casa` é a pasta sem config do git (gitSemConfig).
 */
export function criarRepositorio(pasta, arquivos = {}, casa = pasta) {
  for (const [caminho, valor] of Object.entries(arquivos)) {
    const destino = join(pasta, caminho);
    mkdirSync(dirname(destino), { recursive: true });
    if (valor && typeof valor === 'object' && !Buffer.isBuffer(valor)) symlinkSync(valor.link, destino);
    else writeFileSync(destino, valor);
  }
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=teste', '-c', 'user.email=teste@exemplo.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false', ...args,
  ], { cwd: pasta, env: montarAmbiente(process.env, gitSemConfig(casa)), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  return git('rev-parse', 'HEAD');
}

/** Saídas gravadas no GITHUB_OUTPUT (nome<<DELIMITADOR, valor, DELIMITADOR). */
export function lerSaidas(texto) {
  const saidas = {};
  const linhas = String(texto ?? '').split('\n');
  for (let i = 0; i < linhas.length; i++) {
    const m = /^([A-Za-z_][A-Za-z0-9_-]*)<<(ESTEIRA_[0-9a-f-]+)$/.exec(linhas[i]);
    if (!m) continue;
    const valor = [];
    for (i += 1; i < linhas.length && linhas[i] !== m[2]; i++) valor.push(linhas[i]);
    saidas[m[1]] = valor.join('\n');
  }
  return saidas;
}

/**
 * GitHub falso. rotas: { 'GET /repos/dono/repo/pulls/9': valor }, com o caminho e a query exatos. O valor é o JSON da
 * resposta (status 200), ou uma função ({ metodo, caminho, corpo }) => ({ status, corpo }). Rota que não existe: 404.
 * Toda chamada fica em `chamadas`, até as que dão 404.
 */
export async function subirGitHubFalso(rotas) {
  const chamadas = [];
  const servidor = createServer((pedido, resposta) => {
    let corpo = '';
    pedido.setEncoding('utf8');
    pedido.on('data', (pedaco) => { corpo += pedaco; });
    pedido.on('end', () => {
      const chamada = { metodo: pedido.method, caminho: pedido.url, corpo: corpo ? JSON.parse(corpo) : null };
      chamadas.push(chamada);
      const rota = rotas[`${pedido.method} ${pedido.url}`];
      let status = 200;
      let dados = rota;
      let texto;
      let cabecalhos = {};
      if (rota === undefined) {
        status = 404;
        dados = { message: 'Not Found' };
      } else if (typeof rota === 'function') {
        // texto: corpo cru (o log de um job); cabecalhos: por exemplo o Location de um redirecionamento.
        ({ status = 200, corpo: dados, texto, cabecalhos = {} } = rota(chamada, pedido.headers));
      }
      if (texto !== undefined) {
        resposta.writeHead(status, { 'Content-Type': 'text/plain', ...cabecalhos });
        resposta.end(texto);
        return;
      }
      resposta.writeHead(status, { 'Content-Type': 'application/json', ...cabecalhos });
      resposta.end(dados === undefined ? '' : JSON.stringify(dados));
    });
  });
  await new Promise((pronto) => servidor.listen(0, '127.0.0.1', pronto));
  const { port } = servidor.address();
  return {
    url: `http://127.0.0.1:${port}`,
    chamadas,
    fechar: () => new Promise((pronto) => {
      servidor.closeAllConnections();
      servidor.close(pronto);
    }),
  };
}

/**
 * Roda `node autorizar.mjs <modo>` numa pasta temporária (rodarScript com o script do portão).
 */
export async function rodarDecidir({ modo = 'triagem', ...resto } = {}) {
  return rodarScript({ script: SCRIPT_DECIDIR, args: [modo], ...resto });
}

/**
 * Roda `node <script> <args...>` numa pasta temporária.
 *  - config: o texto do .esteira/config.json (padrão: o CONFIG dos fixtures); false = sem o arquivo; null = uma pasta
 *    no lugar dele;
 *  - git: { arquivos } faz da pasta um repositório git com um commit (o config e os arquivos, como em criarRepositorio),
 *    como o checkout do decidir; sem git, a pasta não é repositório;
 *  - evento: { nome, payload }, gravado no GITHUB_EVENT_PATH (sem evento, nem a variável existe);
 *  - env: variáveis a mais para o filho (CHAMADOR, WORKFLOW_REF, CREDENCIAL, GITHUB_ACTOR...); undefined apaga;
 *  - rotas: as respostas do GitHub falso;
 *  - pasta: uma pasta já pronta (por exemplo, um repositório git); o helper não a apaga.
 * Devolve { status, stdout, stderr, erros, avisos, total, saidas, output, resumo, chamadas, head (com git) }.
 */
export async function rodarScript({
  script, args = [], config = JSON.stringify(CONFIG), evento, env = {}, rotas = {}, pasta, git,
} = {}) {
  if (!script) throw new Error('rodarScript: falta o script');
  const temporaria = mkdtempSync(join(tmpdir(), 'esteira-decidir-'));
  // O repositório (cwd) e, ao lado, o que fica fora dele: resumo, saídas, evento e a casa sem config do git.
  const cwd = pasta ?? join(temporaria, 'repo');
  const fora = join(temporaria, 'fora');
  mkdirSync(fora);
  if (pasta === undefined) mkdirSync(cwd);
  const github = await subirGitHubFalso(rotas);
  try {
    if (pasta === undefined) {
      if (config === null) mkdirSync(join(cwd, '.esteira', 'config.json'), { recursive: true });
      else if (config !== false) {
        mkdirSync(join(cwd, '.esteira'));
        writeFileSync(join(cwd, '.esteira', 'config.json'), config);
      }
    }
    const head = git ? criarRepositorio(cwd, git.arquivos, fora) : undefined;
    const resumo = join(fora, 'resumo.md');
    const saida = join(fora, 'saida.txt');
    const base = {
      ...gitSemConfig(fora),
      GITHUB_STEP_SUMMARY: resumo,
      GITHUB_OUTPUT: saida,
      GITHUB_REPOSITORY: REPOSITORIO,
      GITHUB_API_URL: github.url,
      GITHUB_TOKEN: TOKEN_DE_TESTE,
    };
    if (evento) {
      base.GITHUB_EVENT_PATH = join(fora, 'evento.json');
      base.GITHUB_EVENT_NAME = evento.nome;
      writeFileSync(base.GITHUB_EVENT_PATH, JSON.stringify(evento.payload));
    }
    const ambiente = montarAmbiente(process.env, { ...base, ...env });
    const filho = spawn(process.execPath, [script, ...args], { cwd, env: ambiente, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    filho.stdout.setEncoding('utf8').on('data', (pedaco) => { stdout += pedaco; });
    filho.stderr.setEncoding('utf8').on('data', (pedaco) => { stderr += pedaco; });
    const prazo = setTimeout(() => filho.kill('SIGKILL'), 30_000);
    const status = await new Promise((pronto, falha) => {
      filho.on('error', falha);
      filho.on('close', (codigo) => pronto(codigo));
    }).finally(() => clearTimeout(prazo));
    const conteudoDe = (arquivo) => (existsSync(arquivo) ? readFileSync(arquivo, 'utf8') : '');
    const linhas = (texto, prefixo) => texto.split('\n').filter((linha) => linha.startsWith(prefixo));
    const output = conteudoDe(saida);
    return {
      status,
      stdout,
      stderr,
      erros: linhas(stderr, '::error::'),
      avisos: linhas(stdout, '::notice::'),
      total: linhas(stdout, '::error::').length + linhas(stderr, '::error::').length,
      saidas: lerSaidas(output),
      output,
      resumo: conteudoDe(resumo),
      chamadas: github.chamadas,
      head,
    };
  } finally {
    await github.fechar();
    rmSync(temporaria, { recursive: true, force: true });
  }
}
