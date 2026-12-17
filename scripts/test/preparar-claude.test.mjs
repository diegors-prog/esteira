// preparar-claude.mjs pelo CLI de verdade, num repositório git temporário e com o GitHub falso do cli-decidir.mjs. O
// freio e a reexecução por quem não é o titular param aqui também: no "Re-run failed jobs" o GitHub não roda o decidir
// de novo e reaproveita as saídas dele.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FREIO, MOTIVO_FREIO, MOTIVO_REEXECUCAO } from '../lib.mjs';
import { lerSaidas, montarAmbiente, subirGitHubFalso, TOKEN_DE_TESTE } from './cli-decidir.mjs';
import { CONFIG, REPOSITORIO } from './fixtures.mjs';

const SCRIPT = fileURLToPath(new URL('../preparar-claude.mjs', import.meta.url));
const MOTIVO_CHECKOUT = 'o checkout não é o commit que o portão conferiu; a próxima rodada decide';

/** O que o preparo lê na API para o contexto: a issue e a primeira página dos comentários. */
const ROTAS = Object.freeze({
  [`GET /repos/${REPOSITORIO}/issues/7`]: {
    number: 7, title: 'Uma ideia de teste', body: 'texto da ideia', state: 'open', labels: [],
    user: { login: 'pessoa-a', type: 'User' },
  },
  [`GET /repos/${REPOSITORIO}/issues/7/comments?per_page=100&page=1`]: [],
});
const LEITURAS = Object.freeze(Object.keys(ROTAS));

/** Um repositório git com um commit; o checkout do job claude é este HEAD. */
function repositorioGit(pasta, env) {
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=teste', '-c', 'user.email=teste@exemplo.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=/dev/null', ...args,
  ], { cwd: pasta, env, encoding: 'utf8' }).trim();
  git('init', '-q');
  writeFileSync(join(pasta, 'README.md'), 'x\n');
  git('add', 'README.md');
  git('commit', '-q', '-m', 'base');
  return git('rev-parse', 'HEAD');
}

/**
 * Roda `node preparar-claude.mjs triagem` contra o GitHub falso. O NUCLEO é uma pasta só com o contrato do especialista,
 * que é o que o preparo copia dele.
 * Devolve { status, stdout, stderr, saidas, criouSaida, contexto, chamadas (caminhos pedidos à API) }.
 */
async function rodarPreparar({ sha, env = {}, rotas = ROTAS } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'esteira-preparar-'));
  const repositorio = join(base, 'repo');
  const nucleo = join(base, 'nucleo');
  mkdirSync(repositorio);
  mkdirSync(join(nucleo, 'runtime'), { recursive: true });
  writeFileSync(join(nucleo, 'runtime', 'contrato-especialista.md'), 'contrato de teste\n');
  const github = await subirGitHubFalso(rotas);
  try {
    // Sem a config do git do Mac nem a do runner: só o que o teste passa.
    const isolado = { HOME: base, XDG_CONFIG_HOME: base, GIT_CONFIG_NOSYSTEM: '1' };
    const head = repositorioGit(repositorio, montarAmbiente(process.env, isolado));
    const saida = join(base, 'saida.txt');
    const ambiente = montarAmbiente(process.env, {
      ...isolado,
      GITHUB_OUTPUT: saida,
      GITHUB_REPOSITORY: REPOSITORIO,
      GITHUB_TOKEN: TOKEN_DE_TESTE,
      GITHUB_API_URL: github.url,
      ESTEIRA_CONFIG: JSON.stringify(CONFIG),
      SHA: sha ?? head,
      ISSUE: '7',
      RODADA: '1',
      MODELO: 'sonnet',
      NUCLEO: nucleo,
      RUNNER_TEMP: base,
      ...env,
    });
    const filho = spawn(process.execPath, [SCRIPT, 'triagem'], { cwd: repositorio, env: ambiente, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    filho.stdout.setEncoding('utf8').on('data', (pedaco) => { stdout += pedaco; });
    filho.stderr.setEncoding('utf8').on('data', (pedaco) => { stderr += pedaco; });
    const prazo = setTimeout(() => filho.kill('SIGKILL'), 30_000);
    const status = await new Promise((pronto, falha) => {
      filho.on('error', falha);
      filho.on('close', pronto);
    }).finally(() => clearTimeout(prazo));
    const pastaSaida = join(repositorio, '.esteira', 'saida');
    const contexto = join(pastaSaida, 'issue.md');
    return {
      status,
      stdout,
      stderr,
      saidas: lerSaidas(existsSync(saida) ? readFileSync(saida, 'utf8') : ''),
      criouSaida: existsSync(pastaSaida),
      contexto: existsSync(contexto) ? readFileSync(contexto, 'utf8') : '',
      chamadas: github.chamadas.map((c) => `${c.metodo} ${c.caminho}`),
    };
  } finally {
    await github.fechar();
    rmSync(base, { recursive: true, force: true });
  }
}

/** Parou antes de tudo: pronto=false com o motivo, nada em .esteira/saida, nenhum pedido e nenhuma chamada à API. */
function parouAntes(r, motivo, rotulo) {
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.saidas.pronto, 'false', rotulo);
  assert.equal(r.saidas.motivo, motivo, rotulo);
  assert.equal(r.saidas.prompt, '', rotulo);
  assert.equal(r.saidas.claude_args, '', rotulo);
  assert.equal(r.criouSaida, false, rotulo);
  assert.deepEqual(r.chamadas, [], rotulo);
}

describe('preparar-claude: o freio de novo no job claude', () => {
  it('freio ligado (true, TRUE, com espaços em volta): para com o motivo do freio', async () => {
    for (const valor of ['true', 'TRUE', ' true\n']) {
      parouAntes(await rodarPreparar({ env: { [FREIO]: valor, GITHUB_ACTOR: 'pessoa-a' } }), MOTIVO_FREIO, JSON.stringify(valor));
    }
  });

  it('o freio vem antes de tudo: vence o checkout errado e a reexecução de fora', async () => {
    const r = await rodarPreparar({
      sha: 'f'.repeat(40),
      env: { [FREIO]: 'true', GITHUB_ACTOR: 'pessoa-a', GITHUB_TRIGGERING_ACTOR: 'alguem-de-fora' },
    });
    parouAntes(r, MOTIVO_FREIO);
  });
});

describe('preparar-claude: reexecução por quem não é o titular', () => {
  it('reexecução por alguém de fora: para com o motivo', async () => {
    const r = await rodarPreparar({ env: { GITHUB_ACTOR: 'pessoa-a', GITHUB_TRIGGERING_ACTOR: 'alguem-de-fora' } });
    parouAntes(r, MOTIVO_REEXECUCAO);
  });

  it('checkout errado e reexecução de fora ao mesmo tempo: vale o motivo do checkout, que vem antes', async () => {
    const r = await rodarPreparar({ sha: 'f'.repeat(40), env: { GITHUB_ACTOR: 'pessoa-a', GITHUB_TRIGGERING_ACTOR: 'alguem-de-fora' } });
    parouAntes(r, MOTIVO_CHECKOUT);
  });

  it('reexecução pelo titular (até do run do github-actions[bot]), run sem disparador e freio desligado: pedido pronto', async () => {
    for (const env of [
      { GITHUB_ACTOR: 'github-actions[bot]', GITHUB_TRIGGERING_ACTOR: 'pessoa-a' },
      { GITHUB_ACTOR: 'pessoa-a', GITHUB_TRIGGERING_ACTOR: 'Pessoa-A' },
      { GITHUB_ACTOR: 'pessoa-a' },
      { GITHUB_ACTOR: 'pessoa-a', GITHUB_TRIGGERING_ACTOR: 'pessoa-a', [FREIO]: 'false' },
    ]) {
      const rotulo = JSON.stringify(env);
      const r = await rodarPreparar({ env });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.saidas.motivo, '', rotulo);
      assert.equal(r.saidas.pronto, 'true', rotulo);
      assert.match(r.saidas.prompt, /contexto=\.esteira\/saida\/issue\.md issue=7 rodada=1 /, rotulo);
      assert.match(r.saidas.claude_args, /^--model sonnet$/m, rotulo);
      assert.match(r.contexto, /^# Issue #7 — Uma ideia de teste$/m, rotulo);
      assert.deepEqual(r.chamadas, LEITURAS, rotulo);
    }
  });
});
