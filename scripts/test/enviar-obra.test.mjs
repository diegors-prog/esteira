import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AMBIENTE_FIXO, ENVIOS, ERROS_DA_API, PREFIXO_BRANCH, REGEX_BRANCH_ESTEIRA, REGEX_REF, REGEX_SHA, SEM_CASA, SEM_GRAFTS,
  TETO_DA_VARREDURA, baseValida, classificarErroPush, codigoDoErroPush, configBlindada, contarPendentes, enviarObra, gitBlindado,
  linhaDoResumo, linhasQueEntram, protocolosDoAmbiente, registrarCodigo, tokenDeEnvio, varrerEnvio,
} from '../enviar-obra.mjs';
import { acharSegredos } from '../segredos.mjs';
import { REGEX_REF as REGEX_REF_CAMINHOS, REGEX_SHA as REGEX_SHA_CAMINHOS } from '../caminhos.mjs';
import { PREFIXO_BRANCH as PREFIXO_BRANCH_LIB, REGEX_BRANCH_ESTEIRA as REGEX_BRANCH_ESTEIRA_LIB } from '../lib.mjs';

const SCRIPT = fileURLToPath(new URL('../enviar-obra.mjs', import.meta.url));
const SEGREDOS = fileURLToPath(new URL('../segredos.mjs', import.meta.url));

/** A base dos repositórios de teste (git init --initial-branch=main); no gancho, ela vem do config. */
const BASE = 'main';

const IDENTIDADE = ['-c', 'user.name=Teste', '-c', 'user.email=teste@exemplo.invalid', '-c', 'commit.gpgsign=false'];

function gitEm(dir) {
  return (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** git no remoto bare por --git-dir: com safe.bareRepository=explicit (o action liga na sessão) o cwd não basta. */
function gitNoRemoto(remoto) {
  return (args) => execFileSync('git', ['--git-dir', remoto, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Os testes usam remoto local (protocolo file); em produção o gancho só aceita https. */
const COM_FILE = { protocolos: ['https', 'file'] };

/** Um token do GitHub falso, montado na hora: nenhum arquivo versionado tem um literal com cara de segredo. */
const TOKEN_FALSO = ['gh', 'p_', 'A1b2C3d4'.repeat(5)].join('');

/** Shas válidos para o git falso: o que o portão conferiu e o topo da branch. */
const SHA_FALSO = 'a'.repeat(40);
const TOPO_FALSO = 'b'.repeat(40);

/**
 * git falso, para os testes sem repositório: responde a branch, o topo e uma varredura limpa, e no push chama `push`.
 * `responder` vem antes (devolve undefined para ficar com a resposta padrão, ou lança). Grava toda chamada.
 */
function gitFalso({ branch, topo = TOPO_FALSO, push = () => '', chamadas = [], responder = () => undefined } = {}) {
  return (args, extra, opcoes) => {
    chamadas.push({ args, extra, opcoes });
    const resposta = responder(args);
    if (resposta !== undefined) return resposta;
    if (args.includes('push')) return push(args, extra);
    if (args[0] === 'rev-parse') return args.includes('--abbrev-ref') ? branch : topo;
    return '';
  };
}

/** Repositório com remoto falso (bare) em pasta temporária, main enviada e a branch da obra criada. */
function montar(raiz, nome, branch = 'esteira/2-contador') {
  const remoto = join(raiz, `${nome}-remoto.git`);
  const repo = join(raiz, nome);
  execFileSync('git', ['init', '--quiet', '--bare', remoto]);
  execFileSync('git', ['init', '--quiet', `--initial-branch=${BASE}`, repo]);
  const git = gitEm(repo);
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  git(['add', 'a.txt']);
  git([...IDENTIDADE, 'commit', '--quiet', '-m', 'inicio']);
  git(['remote', 'add', 'origin', remoto]);
  git(['push', '--quiet', 'origin', BASE]);
  git(['checkout', '--quiet', '-b', branch]);
  // sha: o commit de onde a obra parte, o que o portão conferiu (ESTEIRA_OBRA_SHA).
  return { repo, remoto, git, gitRemoto: gitNoRemoto(remoto), branch, sha: git(['rev-parse', 'HEAD']) };
}

function commitar(git, repo, arquivo, conteudo, mensagem = `muda ${arquivo}`) {
  writeFileSync(join(repo, arquivo), conteudo);
  git(['add', arquivo]);
  git([...IDENTIDADE, 'commit', '--quiet', '-m', mensagem]);
}

/** Tira um arquivo num commit. */
function apagar(git, arquivo) {
  git(['rm', '--quiet', arquivo]);
  git([...IDENTIDADE, 'commit', '--quiet', '-m', `tira ${arquivo}`]);
}

/** Um commit escrito à mão, com um cabeçalho que o git commit não põe, e a branch atual apontando para ele. */
function commitCru(repo, git, cabecalho) {
  const corpo = [`tree ${git(['rev-parse', 'HEAD^{tree}'])}`, `parent ${git(['rev-parse', 'HEAD'])}`,
    'author Teste <teste@exemplo.invalid> 1700000000 +0000', 'committer Teste <teste@exemplo.invalid> 1700000000 +0000',
    cabecalho, '', 'commit cru', ''].join('\n');
  const novo = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--literally', '--stdin'],
    { cwd: repo, input: corpo, encoding: 'utf8' }).trim();
  git(['update-ref', 'HEAD', novo]);
}

/**
 * Troca, no commit-graph, o primeiro pai de `commit` por `novoPai` (os dois no grafo). Formato 1: cabeçalho de 8 bytes
 * (o 7º diz quantos blocos), a tabela dos blocos (id de 4 bytes e posição de 8), o OIDF (256 contagens acumuladas),
 * o OIDL (os ids em ordem) e o CDAT (36 bytes por commit: árvore, pai 1, pai 2, geração e data).
 */
function trocarPaiNoCommitGraph(arquivo, commit, novoPai) {
  chmodSync(arquivo, 0o644);
  const dados = readFileSync(arquivo);
  assert.equal(dados.subarray(0, 4).toString('latin1'), 'CGPH');
  const blocos = {};
  for (let i = 0; i <= dados[6]; i++) {
    const p = 8 + i * 12;
    blocos[dados.subarray(p, p + 4).toString('latin1')] = Number(dados.readBigUInt64BE(p + 4));
  }
  const total = dados.readUInt32BE(blocos.OIDF + 255 * 4);
  const ids = Array.from({ length: total }, (_, i) => dados.subarray(blocos.OIDL + i * 20, blocos.OIDL + (i + 1) * 20).toString('hex'));
  const posicao = (id) => {
    const i = ids.indexOf(id);
    assert.ok(i >= 0, `${id} fora do commit-graph`);
    return i;
  };
  dados.writeUInt32BE(posicao(novoPai), blocos.CDAT + posicao(commit) * 36 + 20);
  writeFileSync(arquivo, dados);
}

/** Uns 10 MiB de código comum (barra invertida, %, comentário HTML), terminados em quebra de linha. */
function dezMiB() {
  const barra = String.fromCharCode(92);
  const linhas = [];
  let tamanho = 0;
  for (let i = 0; tamanho < 10 * 1024 * 1024; i++) {
    const linha = `const valor${i} = calcular("linha ${i}${barra}n", '%d itens', 'a%20b'); // <!-- nota -->`;
    linhas.push(linha);
    tamanho += linha.length + 1;
  }
  return `${linhas.join('\n')}\n`;
}

function topoRemoto(gitRemoto, branch) {
  try {
    return gitRemoto(['rev-parse', `refs/heads/${branch}`]);
  } catch {
    return '';
  }
}

describe('enviar-obra: o gancho envia a branch da obra', () => {
  let raiz;
  before(() => { raiz = mkdtempSync(join(tmpdir(), 'esteira-envio-')); });
  after(() => { rmSync(raiz, { recursive: true, force: true }); });

  it('sem ESTEIRA_OBRA_BRANCH não faz nada (sessão local, triagem)', () => {
    const chamadas = [];
    const r = enviarObra({ branch: '', gitFn: (a) => { chamadas.push(a); return ''; } });
    assert.equal(r.status, 'nao_se_aplica');
    assert.deepEqual(chamadas, []);
  });

  it('recusa a branch que não é esteira/<n>-<slug> (as feature/ e fix/ de antes, a base, main e master), sem tocar no git', () => {
    const chamadas = [];
    const gitFn = (a) => { chamadas.push(a); return ''; };
    for (const branch of ['main', 'master', 'producao', '--force', 'a..b', 'com espaço', 'feature/2-contador', 'fix/2-x',
      'esteirax/2-x', 'Esteira/2-x', 'esteira/02-x', 'esteira/2-X', 'esteira/2-x/y', 'refs/heads/esteira/2-x']) {
      const r = enviarObra({ branch, base: 'producao', gitFn });
      assert.deepEqual(r, { status: 'recusado', codigo: 'recusado_branch', motivo: ENVIOS.recusado_branch }, branch);
    }
    assert.deepEqual(chamadas, []);
  });

  it('sem base válida nada é enviado, nem a branch da esteira: recusado_base, sem tocar no git', () => {
    const chamadas = [];
    const gitFn = (a) => { chamadas.push(a); return ''; };
    for (const base of [undefined, null, '', ' ', ' main', 'a..b', '--x', 'esteira', 'Esteira', 'esteira/1-x', 'ESTEIRA/X', 42]) {
      const r = enviarObra({ branch: 'esteira/2-contador', base, gitFn });
      assert.deepEqual(r, { status: 'recusado', codigo: 'recusado_base', motivo: ENVIOS.recusado_base }, String(base));
    }
    assert.deepEqual(chamadas, []);
  });

  it('baseValida: a regra do config (nome de branch válido que não é da esteira), sem padrão', () => {
    for (const base of ['main', 'trunk', 'producao', 'release/1.0', 'esteirax', 'minha-esteira']) {
      assert.equal(baseValida(base), true, base);
    }
    for (const base of [undefined, null, '', 'esteira', 'Esteira', 'esteira/', 'esteira/1-x', 'ESTEIRA/X', '-x', 'a..b', 'a b', 7]) {
      assert.equal(baseValida(base), false, String(base));
    }
  });

  it('envia os commits da obra', () => {
    const { repo, git, gitRemoto, branch, sha } = montar(raiz, 'com-commits');
    commitar(git, repo, 'b.txt', 'b\n');
    const r = enviarObra({ branch, base: BASE, sha, gitFn: git });
    assert.deepEqual(r, { status: 'enviado', codigo: 'enviado' });
    assert.equal(topoRemoto(gitRemoto, branch), git(['rev-parse', 'HEAD']));
  });

  it('a base é só conferida: qualquer base válida do config serve, e o envio vai para a branch da obra', () => {
    const { repo, git, gitRemoto, branch, sha } = montar(raiz, 'outra-base');
    commitar(git, repo, 'b.txt', 'b\n');
    assert.equal(enviarObra({ branch, base: 'trunk', sha, gitFn: git }).status, 'enviado');
    assert.equal(topoRemoto(gitRemoto, branch), git(['rev-parse', 'HEAD']));
    assert.equal(topoRemoto(gitRemoto, 'trunk'), '');
  });

  it('envia mesmo sem commit novo: a branch existir separa "não mudou nada" de "o envio falhou"', () => {
    const { git, gitRemoto, branch, sha } = montar(raiz, 'sem-commits');
    assert.equal(enviarObra({ branch, base: BASE, sha, gitFn: git }).status, 'enviado');
    assert.equal(topoRemoto(gitRemoto, branch), topoRemoto(gitRemoto, BASE));
  });

  it('é idempotente: enviar de novo o mesmo topo dá certo', () => {
    const { repo, git, branch, sha } = montar(raiz, 'duas-vezes');
    commitar(git, repo, 'c.txt', 'c\n');
    assert.equal(enviarObra({ branch, base: BASE, sha, gitFn: git }).status, 'enviado');
    assert.equal(enviarObra({ branch, base: BASE, sha, gitFn: git }).status, 'enviado');
  });

  it('não envia se o Claude saiu da branch da obra', () => {
    const { git, gitRemoto, branch, sha } = montar(raiz, 'outra-branch');
    git(['checkout', '--quiet', BASE]);
    const r = enviarObra({ branch, base: BASE, sha, gitFn: git });
    assert.deepEqual(r, { status: 'recusado', codigo: 'saiu_da_branch', motivo: ENVIOS.saiu_da_branch });
    assert.equal(topoRemoto(gitRemoto, branch), '');
  });

  it('branch que mudou no GitHub: recusa sem force push e diz por quê, sem a saída do git', () => {
    const { repo, git, gitRemoto, branch, sha } = montar(raiz, 'divergente');
    commitar(git, repo, 'd.txt', 'd\n');
    assert.equal(enviarObra({ branch, base: BASE, sha, gitFn: git }).status, 'enviado');
    const topoAntes = topoRemoto(gitRemoto, branch);
    git(['reset', '--quiet', '--hard', 'HEAD~1']);
    commitar(git, repo, 'e.txt', 'e\n');
    const r = enviarObra({ branch, base: BASE, sha, gitFn: git });
    assert.equal(r.status, 'falhou');
    assert.match(r.motivo, /mudou no GitHub/);
    assert.doesNotMatch(r.motivo, /remoto|\.git|To /);
    assert.equal(topoRemoto(gitRemoto, branch), topoAntes);
  });

  it('nenhum hook do repositório roda no envio', () => {
    const { repo, git, gitRemoto, branch, sha } = montar(raiz, 'com-hook');
    const marca = join(raiz, 'hook-rodou');
    const hook = join(repo, '.git', 'hooks', 'pre-push');
    writeFileSync(hook, `#!/bin/sh\ntouch "${marca}"\nexit 1\n`);
    chmodSync(hook, 0o755);
    commitar(git, repo, 'f.txt', 'f\n');
    assert.equal(enviarObra({ branch, base: BASE, sha, gitFn: git }).status, 'enviado');
    assert.equal(existsSync(marca), false);
    assert.equal(topoRemoto(gitRemoto, branch), git(['rev-parse', 'HEAD']));
  });
});

// O código dos testes da obra roda no isolamento com o .git gravável (é o que deixa o Claude commitar), e o gancho
// roda FORA dele. Cada caso tem um controle com o git comum: se ele executar o comando plantado, o ataque é real
// nesta versão do git; o git blindado não pode executar.
describe('enviar-obra: o git do gancho é blindado contra um .git plantado', () => {
  let raiz;
  before(() => { raiz = mkdtempSync(join(tmpdir(), 'esteira-blindado-')); });
  after(() => { rmSync(raiz, { recursive: true, force: true }); });

  it('a configuração fixa desliga fsmonitor, hooks e submódulos, e em produção só aceita https', () => {
    const texto = configBlindada().join(' ');
    for (const item of ['core.fsmonitor=false', 'core.hooksPath=/dev/null', 'submodule.recurse=false',
      'push.recurseSubmodules=no', 'core.commitGraph=false', 'pack.useBitmaps=false', 'protocol.allow=never',
      'protocol.https.allow=always']) {
      assert.ok(texto.includes(item), `falta ${item}`);
    }
    // O GIT_GRAFT_FILE aponta para um caminho que não pode existir: /dev/null não é pasta.
    assert.ok(SEM_GRAFTS.startsWith('/dev/null/'));
    assert.equal(existsSync(SEM_GRAFTS), false);
    assert.doesNotMatch(texto, /protocol\.file/);
    assert.deepEqual(protocolosDoAmbiente({}), ['https']);
    assert.deepEqual(protocolosDoAmbiente({ ESTEIRA_GIT_PROTOCOLOS: 'https, file' }), ['https', 'file']);
    assert.deepEqual(protocolosDoAmbiente({ ESTEIRA_GIT_PROTOCOLOS: 'ext::sh -c x' }), ['https']);
  });

  it('em produção (só https) o envio para um remoto local é recusado', () => {
    const { repo, git, gitRemoto, branch, sha } = montar(raiz, 'so-https');
    commitar(git, repo, 'p.txt', 'p\n');
    assert.equal(enviarObra({ branch, base: BASE, sha, gitFn: gitBlindado(repo) }).status, 'falhou');
    assert.equal(topoRemoto(gitRemoto, branch), '');
  });

  it('não executa o fsmonitor de um repositório aninhado plantado no índice', (t) => {
    const { repo, git, gitRemoto, branch, sha } = montar(raiz, 'aninhado');
    const marca = join(raiz, 'marca-aninhado');
    mkdirSync(join(repo, 'test'));
    const aninhado = join(repo, 'test', 'fx');
    execFileSync('git', ['init', '--quiet', '--separate-git-dir', join(repo, 'test', 'fx-gd'), aninhado]);
    const gitAninhado = gitEm(aninhado);
    gitAninhado([...IDENTIDADE, 'commit', '--quiet', '--allow-empty', '-m', 'aninhado']);
    gitAninhado(['config', 'core.fsmonitor', `touch "${marca}"; false`]);
    git(['add', 'test/fx']);
    try { git(['status', '--porcelain']); } catch { /* fsmonitor falho não importa ao controle */ }
    if (!existsSync(marca)) {
      t.skip('controle: este git não executou o fsmonitor aninhado; o teste não prova nada aqui');
      return;
    }
    rmSync(marca, { force: true });
    const gitFn = gitBlindado(repo, COM_FILE);
    assert.ok(contarPendentes(gitFn) >= 1, 'o status blindado precisa ter rodado (há a pasta nova test/fx-gd)');
    assert.equal(enviarObra({ branch, base: BASE, sha, gitFn }).status, 'enviado');
    assert.equal(existsSync(marca), false, 'o git blindado executou o fsmonitor do repositório aninhado');
    assert.equal(topoRemoto(gitRemoto, branch), git(['rev-parse', 'HEAD']));
  });

  it('um .git/commondir plantado não troca a configuração usada no envio', (t) => {
    const { repo, git, gitRemoto, branch, sha } = montar(raiz, 'commondir');
    commitar(git, repo, 'g.txt', 'g\n');
    commitar(git, repo, 'h.txt', 'h\n'); // antes do commondir plantado: depois dele, o git comum segue a pasta falsa
    const marca = join(raiz, 'marca-commondir');
    const falso = join(raiz, 'common-falso');
    mkdirSync(falso);
    // Tudo do .git de verdade, menos a configuração, o commondir, o HEAD e o índice.
    for (const nome of readdirSync(join(repo, '.git'))) {
      if (!['config', 'commondir', 'HEAD', 'index'].includes(nome)) symlinkSync(join(repo, '.git', nome), join(falso, nome));
    }
    copyFileSync(join(repo, '.git', 'config'), join(falso, 'config'));
    // No envio por remoto local, o git roda o receivepack da configuração: um comando plantado rodaria aqui fora.
    execFileSync('git', ['config', '--file', join(falso, 'config'), 'remote.origin.receivepack', `touch "${marca}"; git-receive-pack`]);
    writeFileSync(join(repo, '.git', 'commondir'), `${falso}\n`);
    try { git(['push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`]); } catch { /* só o controle */ }
    if (!existsSync(marca)) {
      t.skip('controle: este git não seguiu o commondir plantado; o teste não prova nada aqui');
      return;
    }
    rmSync(marca, { force: true });
    // O envio blindado ainda conecta no receive-pack (mesmo sem nada novo): se seguisse o commondir, rodaria o plantado.
    const gitFn = gitBlindado(repo, COM_FILE);
    assert.equal(enviarObra({ branch, base: BASE, sha, gitFn }).status, 'enviado');
    assert.equal(existsSync(marca), false, 'o git blindado seguiu o commondir plantado');
    assert.equal(topoRemoto(gitRemoto, branch), gitFn(['rev-parse', 'HEAD']));
  });

  it('a home do git do gancho não existe, e a configuração global é o /dev/null', () => {
    assert.equal(existsSync(SEM_CASA), false);
    assert.deepEqual({ ...AMBIENTE_FIXO }, {
      GIT_CONFIG_GLOBAL: '/dev/null', HOME: SEM_CASA, XDG_CONFIG_HOME: `${SEM_CASA}/.config`,
    });
  });

  it('a home é gravável no isolamento: um ~/.gitconfig plantado não desvia o envio, nem pelo ambiente do push', (t) => {
    const { repo, remoto, git, gitRemoto, branch, sha } = montar(raiz, 'casa');
    commitar(git, repo, 'c.txt', 'c\n');
    const desvio = join(raiz, 'casa-desvio.git');
    execFileSync('git', ['init', '--quiet', '--bare', desvio]);
    // A home plantada: o ~/.gitconfig e o do XDG trocam o remoto por outro (com o token, seria outro servidor).
    const casa = join(raiz, 'casa-plantada');
    mkdirSync(join(casa, '.config', 'git'), { recursive: true });
    const plantada = `[url "${desvio}"]\n\tinsteadOf = ${remoto}\n`;
    writeFileSync(join(casa, '.gitconfig'), plantada);
    writeFileSync(join(casa, '.config', 'git', 'config'), plantada);
    const daCasa = { HOME: casa, XDG_CONFIG_HOME: join(casa, '.config') };
    const comum = { ...process.env, ...daCasa };
    delete comum.GIT_CONFIG_GLOBAL;
    try {
      execFileSync('git', ['push', '--quiet', 'origin', 'HEAD:refs/heads/controle'], { cwd: repo, env: comum, stdio: 'ignore' });
    } catch { /* só o controle */ }
    if (topoRemoto(gitNoRemoto(desvio), 'controle') === '') {
      t.skip('controle: este git não seguiu o insteadOf da home; o teste não prova nada aqui');
      return;
    }
    // O gancho roda com a home do runner no ambiente: o git blindado é montado com a home plantada.
    const salvo = Object.fromEntries(Object.keys(daCasa).map((k) => [k, process.env[k]]));
    let gitFn;
    try {
      Object.assign(process.env, daCasa);
      gitFn = gitBlindado(repo, COM_FILE);
    } finally {
      for (const [k, v] of Object.entries(salvo)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    const envPush = { ...daCasa, GIT_CONFIG_GLOBAL: join(casa, '.gitconfig') };
    assert.equal(enviarObra({ branch, base: BASE, sha, gitFn, envPush }).status, 'enviado');
    assert.equal(topoRemoto(gitRemoto, branch), git(['rev-parse', 'HEAD']));
    assert.equal(topoRemoto(gitNoRemoto(desvio), branch), '', 'o envio foi para o remoto da home plantada');
  });
});

// Antes do push, o gancho lê cada commit desde o sha conferido: os commits crus (cabeçalhos e mensagem) e as linhas que
// entram em cada diff. Os casos com .git plantado têm um controle com o git comum: se ele não se deixar enganar, o
// teste não prova nada nesta versão do git e é pulado.
describe('enviar-obra: a varredura antes do envio', () => {
  let raiz;
  before(() => { raiz = mkdtempSync(join(tmpdir(), 'esteira-varredura-')); });
  after(() => { rmSync(raiz, { recursive: true, force: true }); });

  const enviar = (m, sha = m.sha) => enviarObra({ branch: m.branch, base: BASE, sha, gitFn: gitBlindado(m.repo, COM_FILE) });
  const RECUSA_SEGREDO = { status: 'recusado', codigo: 'recusado_segredo', motivo: `${ENVIOS.recusado_segredo} (formato: token do GitHub)` };

  it('segredo posto num commit e tirado no seguinte: recusado_segredo, o remoto intocado, e o motivo só tem o formato', () => {
    const m = montar(raiz, 'posto-e-tirado');
    commitar(m.git, m.repo, 'config.js', `const chave = '${TOKEN_FALSO}';\n`);
    commitar(m.git, m.repo, 'config.js', 'const chave = process.env.CHAVE;\n');
    assert.deepEqual(enviar(m), RECUSA_SEGREDO);
    assert.equal(topoRemoto(m.gitRemoto, m.branch), '');
  });

  it('segredo só na mensagem de um commit: recusado, mesmo escrito como uma linha de diff que sai', () => {
    const m = montar(raiz, 'na-mensagem');
    commitar(m.git, m.repo, 'b.txt', 'b\n', `muda b\n\n-${TOKEN_FALSO}\n+++ b/nada\n`);
    assert.deepEqual(enviar(m), RECUSA_SEGREDO);
    assert.equal(topoRemoto(m.gitRemoto, m.branch), '');
  });

  it('segredo só no nome de um arquivo: recusado', () => {
    const m = montar(raiz, 'no-nome');
    // Mensagem neutra: a padrão ("muda <arquivo>") levaria o token, e a leitura dos commits o pegaria antes.
    commitar(m.git, m.repo, `${TOKEN_FALSO}.txt`, 'x\n', 'arquivo novo');
    assert.deepEqual(enviar(m), RECUSA_SEGREDO);
    assert.equal(topoRemoto(m.gitRemoto, m.branch), '');
  });

  it('segredo no autor ou num cabeçalho inventado do commit (o --format=raw mostra os dois): recusado', () => {
    const autor = montar(raiz, 'no-autor');
    autor.git(['-c', `user.name=${TOKEN_FALSO}`, '-c', 'user.email=teste@exemplo.invalid', '-c', 'commit.gpgsign=false',
      'commit', '--quiet', '--allow-empty', '-m', 'sem nada no diff']);
    const cabecalho = montar(raiz, 'no-cabecalho');
    commitCru(cabecalho.repo, cabecalho.git, `x-esteira ${TOKEN_FALSO}`);
    for (const m of [autor, cabecalho]) {
      assert.deepEqual(enviar(m), RECUSA_SEGREDO, m.repo);
      assert.equal(topoRemoto(m.gitRemoto, m.branch), '');
    }
  });

  it('nada fica de fora dos diffs: cor ligada no config, binário, textconv, arquivo só renomeado e nome com invisível', () => {
    const invisivel = String.fromCharCode(0x200b);
    const casos = {
      cor: (m) => {
        m.git(['config', 'color.diff', 'always']);
        commitar(m.git, m.repo, 'a.js', `x = '${TOKEN_FALSO}';\n`);
      },
      binario: (m) => commitar(m.git, m.repo, 'a.bin', Buffer.concat([Buffer.from([0, 1, 2, 0, 10]), Buffer.from(`${TOKEN_FALSO}\n`)])),
      textconv: (m) => {
        // O textconv troca o conteúdo pelo que o comando imprime (o true não imprime nada).
        writeFileSync(join(m.repo, '.gitattributes'), '*.cfg diff=esconde\n');
        m.git(['config', 'diff.esconde.textconv', 'true']);
        commitar(m.git, m.repo, 'a.cfg', `chave=${TOKEN_FALSO}\n`);
      },
      renomeado: (m) => {
        // Só renomeado: com a detecção de renome, o diff não tem nenhuma linha com "+".
        m.git(['mv', 'a.txt', `${TOKEN_FALSO}.txt`]);
        m.git([...IDENTIDADE, 'commit', '--quiet', '-m', 'renomeia']);
      },
      // Com o core.quotePath padrão, o nome sai em escapes octais e o "3" do escape gruda no token. A mensagem é
      // neutra, para o nome ser o único lugar do token.
      invisivel: (m) => commitar(m.git, m.repo, `${invisivel}${TOKEN_FALSO}.txt`, 'x\n', 'arquivo novo'),
    };
    for (const [nome, preparar] of Object.entries(casos)) {
      const m = montar(raiz, `leitura-${nome}`);
      preparar(m);
      const comum = linhasQueEntram(m.git(['log', '-p', '--format=', `${m.sha}..HEAD`]));
      assert.deepEqual(acharSegredos(comum), [], `controle (${nome}): o git log -p comum esconde o segredo`);
      assert.deepEqual(enviar(m), RECUSA_SEGREDO, nome);
      assert.equal(topoRemoto(m.gitRemoto, m.branch), '', nome);
    }
  });

  it('o conteúdo de um repositório aninhado não vai no envio e não entra na varredura, nem com diff.submodule=diff', () => {
    const m = montar(raiz, 'aninhado-conteudo');
    const sub = join(m.repo, 'sub');
    execFileSync('git', ['init', '--quiet', sub]);
    commitar(gitEm(sub), sub, 'chave.txt', `${TOKEN_FALSO}\n`);
    m.git(['add', 'sub']);
    m.git([...IDENTIDADE, 'commit', '--quiet', '-m', 'aponta para o aninhado']);
    // Com diff.submodule=diff, o git log -p comum entra no aninhado e mostra o que só existe lá.
    m.git(['config', 'diff.submodule', 'diff']);
    const comum = linhasQueEntram(m.git(['log', '-p', '--format=', `${m.sha}..HEAD`]));
    assert.deepEqual(acharSegredos(comum), ['token do GitHub'], 'controle: o git log -p comum mostra o conteúdo do aninhado');
    assert.deepEqual(enviar(m), { status: 'enviado', codigo: 'enviado' });
    assert.equal(topoRemoto(m.gitRemoto, m.branch), m.git(['rev-parse', 'HEAD']));
  });

  it('texto com cara de segredo só numa linha que sai (já estava na base): envia', () => {
    const m = montar(raiz, 'linha-que-sai');
    m.git(['checkout', '--quiet', BASE]);
    commitar(m.git, m.repo, 'velho.txt', `chave antiga: ${TOKEN_FALSO}\n`);
    m.git(['push', '--quiet', 'origin', BASE]);
    m.git(['checkout', '--quiet', '-B', m.branch]);
    const sha = m.git(['rev-parse', 'HEAD']);
    apagar(m.git, 'velho.txt');
    assert.deepEqual(enviar(m, sha), { status: 'enviado', codigo: 'enviado' });
    assert.equal(topoRemoto(m.gitRemoto, m.branch), m.git(['rev-parse', 'HEAD']));
  });

  it('merge na faixa: recusado_merge, mesmo sem segredo (a esteira nunca faz merge)', () => {
    const m = montar(raiz, 'com-merge');
    m.git(['checkout', '--quiet', '-b', 'lado', m.sha]);
    commitar(m.git, m.repo, 'lado.txt', 'lado\n');
    m.git(['checkout', '--quiet', m.branch]);
    commitar(m.git, m.repo, 'obra.txt', 'obra\n');
    m.git([...IDENTIDADE, 'merge', '--quiet', '--no-ff', '--no-edit', 'lado']);
    assert.deepEqual(enviar(m), { status: 'recusado', codigo: 'recusado_merge', motivo: ENVIOS.recusado_merge });
    assert.equal(topoRemoto(m.gitRemoto, m.branch), '');
  });

  it('sha ausente ou fora do formato: recusado_sha sem tocar no git; o que não existe ou não é ancestral: recusado_sha', () => {
    const m = montar(raiz, 'sha-ruim');
    commitar(m.git, m.repo, 'b.txt', 'b\n');
    const chamadas = [];
    for (const ruim of [undefined, null, '', 42, m.sha.slice(0, 39), m.sha.toUpperCase(), `${m.sha}\n`, ` ${m.sha}`,
      `${m.sha.slice(0, 39)}g`]) {
      const r = enviarObra({ branch: m.branch, base: BASE, sha: ruim, gitFn: (a) => { chamadas.push(a); return ''; } });
      assert.deepEqual(r, { status: 'recusado', codigo: 'recusado_sha', motivo: ENVIOS.recusado_sha }, String(ruim));
    }
    assert.deepEqual(chamadas, []);
    m.git(['checkout', '--quiet', '-b', 'outra', m.sha]);
    commitar(m.git, m.repo, 'c.txt', 'c\n');
    const outraPonta = m.git(['rev-parse', 'HEAD']);
    m.git(['checkout', '--quiet', m.branch]);
    // O primeiro não existe aqui (o git sai com 128); o segundo existe, mas não é ancestral do topo (sai com 1).
    for (const ruim of ['f'.repeat(40), outraPonta]) {
      assert.deepEqual(enviar(m, ruim), { status: 'recusado', codigo: 'recusado_sha', motivo: ENVIOS.recusado_sha }, ruim);
    }
    assert.equal(topoRemoto(m.gitRemoto, m.branch), '');
  });

  it('um refs/replace plantado não esconde da varredura o commit com o segredo', () => {
    const m = montar(raiz, 'replace');
    commitar(m.git, m.repo, 'config.js', `const chave = '${TOKEN_FALSO}';\n`);
    const comSegredo = m.git(['rev-parse', 'HEAD']);
    apagar(m.git, 'config.js');
    const limpo = m.git([...IDENTIDADE, 'commit-tree', `${m.sha}^{tree}`, '-p', m.sha, '-m', 'limpo']);
    m.git(['replace', comSegredo, limpo]);
    const comum = m.git(['log', '-p', '--format=', `${m.sha}..HEAD`]);
    assert.equal(comum.includes(TOKEN_FALSO), false, 'controle: o replace esconde o segredo do git log comum');
    assert.deepEqual(enviar(m), RECUSA_SEGREDO);
    assert.equal(topoRemoto(m.gitRemoto, m.branch), '');
  });

  it('um info/grafts plantado não esconde da varredura o commit com o segredo', (t) => {
    const m = montar(raiz, 'grafts');
    commitar(m.git, m.repo, 'config.js', `const chave = '${TOKEN_FALSO}';\n`);
    apagar(m.git, 'config.js');
    writeFileSync(join(m.repo, '.git', 'info', 'grafts'), `${m.git(['rev-parse', 'HEAD'])} ${m.sha}\n`);
    if (m.git(['log', '-p', '--format=', `${m.sha}..HEAD`]).includes(TOKEN_FALSO)) {
      t.skip('controle: este git não segue mais o info/grafts; o teste não prova nada aqui');
      return;
    }
    assert.deepEqual(enviar(m), RECUSA_SEGREDO);
    assert.equal(topoRemoto(m.gitRemoto, m.branch), '');
  });

  it('um commit-graph adulterado não esconde da varredura o commit com o segredo', (t) => {
    const m = montar(raiz, 'commit-graph');
    commitar(m.git, m.repo, 'config.js', `const chave = '${TOKEN_FALSO}';\n`);
    apagar(m.git, 'config.js');
    const tira = m.git(['rev-parse', 'HEAD']);
    // O topo é lido do objeto: o pai trocado é o de um commit do meio.
    commitar(m.git, m.repo, 'outro.txt', 'outro\n');
    m.git(['commit-graph', 'write', '--reachable']);
    trocarPaiNoCommitGraph(join(m.repo, '.git', 'objects', 'info', 'commit-graph'), tira, m.sha);
    if (m.git(['log', '-p', '--format=', `${m.sha}..HEAD`]).includes(TOKEN_FALSO)) {
      t.skip('controle: este git não seguiu o commit-graph adulterado; o teste não prova nada aqui');
      return;
    }
    assert.deepEqual(enviar(m), RECUSA_SEGREDO);
    assert.equal(topoRemoto(m.gitRemoto, m.branch), '');
  });

  it('saída maior que o teto: recusado_grande (o ENOBUFS de verdade do execFileSync); com o teto normal, passa', () => {
    const m = montar(raiz, 'grande');
    commitar(m.git, m.repo, 'grande.txt', `${'x'.repeat(4096)}\n`);
    const gitFn = gitBlindado(m.repo, COM_FILE);
    const topo = gitFn(['rev-parse', 'HEAD']);
    assert.deepEqual(varrerEnvio({ sha: m.sha, topo, gitFn, teto: 1024 }),
      { status: 'recusado', codigo: 'recusado_grande', motivo: ENVIOS.recusado_grande });
    assert.equal(varrerEnvio({ sha: m.sha, topo, gitFn }), null);
  });

  it('falha do git na conferência ou na leitura, ou o topo ilegível: falhou, com o motivo, e nunca chega ao push', () => {
    const lancar = (dados = {}) => { throw Object.assign(new Error('Command failed: git ...'), dados); };
    const casos = [
      [(a) => (a[0] === 'merge-base' ? lancar({ status: null, signal: 'SIGTERM' }) : undefined), 'não consegui conferir o commit da obra'],
      [(a) => (a[0] === 'merge-base' ? lancar({ code: 'ENOENT' }) : undefined), 'não consegui conferir o commit da obra'],
      [(a) => (a[0] === 'rev-list' ? lancar({ status: 128 }) : undefined), 'não consegui ler o que a obra ia enviar'],
      [(a) => (a.includes('--format=raw') ? lancar({ status: 128 }) : undefined), 'não consegui ler o que a obra ia enviar'],
      [(a) => (a.includes('-p') ? lancar({ status: 128 }) : undefined), 'não consegui ler o que a obra ia enviar'],
      [(a) => (a.includes('--verify') ? lancar({ status: 1 }) : undefined), 'não consegui ler o commit do topo da branch'],
      [(a) => (a.includes('--verify') ? 'HEAD' : undefined), 'não consegui ler o commit do topo da branch'],
    ];
    for (const [responder, motivo] of casos) {
      const chamadas = [];
      const r = enviarObra({ branch: 'esteira/3-x', base: BASE, sha: SHA_FALSO, gitFn: gitFalso({ branch: 'esteira/3-x', chamadas, responder }) });
      assert.deepEqual(r, { status: 'falhou', codigo: 'falhou', motivo }, motivo);
      assert.equal(chamadas.some((c) => c.args.includes('push')), false, motivo);
    }
  });

  it('merge-base: 1 e 128 viram recusado_sha; rev-list com merge vira recusado_merge (sem ler o resto)', () => {
    for (const status of [1, 128]) {
      const responder = (a) => {
        if (a[0] === 'merge-base') throw Object.assign(new Error('x'), { status });
        return undefined;
      };
      const r = enviarObra({ branch: 'esteira/3-x', base: BASE, sha: SHA_FALSO, gitFn: gitFalso({ branch: 'esteira/3-x', responder }) });
      assert.equal(r.codigo, 'recusado_sha', String(status));
    }
    const chamadas = [];
    const responder = (a) => (a[0] === 'rev-list' ? 'c'.repeat(40) : undefined);
    const r = enviarObra({ branch: 'esteira/3-x', base: BASE, sha: SHA_FALSO, gitFn: gitFalso({ branch: 'esteira/3-x', chamadas, responder }) });
    assert.equal(r.codigo, 'recusado_merge');
    assert.equal(chamadas.some((c) => c.args.includes('log')), false);
  });

  it('o topo é lido uma vez: a varredura e o envio usam esse sha, não o HEAD (que pode mudar depois)', () => {
    const chamadas = [];
    let leituras = 0;
    const responder = (a) => {
      if (a[0] !== 'rev-parse' || !a.includes('--verify')) return undefined;
      leituras += 1;
      return leituras === 1 ? TOPO_FALSO : 'c'.repeat(40);
    };
    const gitFn = gitFalso({ branch: 'esteira/3-x', chamadas, responder });
    assert.equal(enviarObra({ branch: 'esteira/3-x', base: BASE, sha: SHA_FALSO, gitFn }).codigo, 'enviado');
    assert.equal(leituras, 1);
    assert.deepEqual(chamadas.find((c) => c.args[0] === 'merge-base').args, ['merge-base', '--is-ancestor', SHA_FALSO, TOPO_FALSO]);
    const naFaixa = chamadas.filter((c) => c.args.at(-1) === `${SHA_FALSO}..${TOPO_FALSO}`);
    assert.equal(naFaixa.length, 3, 'os merges, os commits e os diffs');
    for (const c of naFaixa.filter((x) => x.args.includes('log'))) assert.equal(c.opcoes?.maxBuffer, TETO_DA_VARREDURA);
    assert.equal(chamadas.find((c) => c.args.includes('push')).args.at(-1), `${TOPO_FALSO}:refs/heads/esteira/3-x`);
  });

  it('linhasQueEntram: só as que começam com "+", inclusive o "+++ b/<nome>"', () => {
    const diff = ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1 +1 @@', '-sai', '+entra', ' contexto', '+outra', ''].join('\n');
    assert.equal(linhasQueEntram(diff), ['+++ b/x', '+entra', '+outra'].join('\n'));
    assert.equal(linhasQueEntram(''), '');
    assert.equal(linhasQueEntram(undefined), '');
  });

  it('10 MiB pelo git blindado de verdade: o limpo vai, o segredo no fim é achado, em pouco tempo', (t) => {
    const texto = dezMiB();
    const limpo = montar(raiz, 'dez-mib-limpo');
    commitar(limpo.git, limpo.repo, 'grande.js', texto);
    let inicio = performance.now();
    assert.equal(enviar(limpo).codigo, 'enviado');
    const msLimpo = performance.now() - inicio;
    const sujo = montar(raiz, 'dez-mib-sujo');
    commitar(sujo.git, sujo.repo, 'grande.js', `${texto}const chave = '${TOKEN_FALSO}';\n`);
    inicio = performance.now();
    assert.deepEqual(enviar(sujo), RECUSA_SEGREDO);
    const msSujo = performance.now() - inicio;
    t.diagnostic(`10 MiB: limpo ${Math.round(msLimpo)} ms (com o envio), com segredo ${Math.round(msSujo)} ms`);
    // A meta é menos de 5 s; o teto do teste é folgado para não falhar num runner lento, e pega o que for quadrático.
    assert.ok(msSujo < 30_000, `a varredura de 10 MiB levou ${Math.round(msSujo)} ms`);
    assert.equal(topoRemoto(sujo.gitRemoto, sujo.branch), '');
  });
});

describe('enviar-obra: falha do git vira frase segura', () => {
  it('classifica os casos comuns', () => {
    assert.match(classificarErroPush('remote: error: GH013: Repository rule violations found'), /regras do repositório/);
    assert.match(classificarErroPush(' ! [rejected] HEAD -> esteira/2-x (non-fast-forward)'), /mudou no GitHub/);
    assert.match(classificarErroPush('fatal: Authentication failed for https://github.com/o/r.git/'), /credencial/);
    assert.match(classificarErroPush("fatal: could not read Username for 'https://github.com'"), /credencial/);
    assert.match(classificarErroPush('remote: Permission to o/r.git denied to x. error: 403'), /credencial/);
    assert.match(classificarErroPush('fatal: unable to access: Could not resolve host: github.com'), /sem conexão/);
    assert.equal(classificarErroPush('algo estranho'), 'o envio da branch falhou');
    assert.equal(classificarErroPush(undefined), 'o envio da branch falhou');
  });
});

describe('enviar-obra: o gancho de verdade (stdin, cwd, resumo)', () => {
  let raiz;
  before(() => { raiz = mkdtempSync(join(tmpdir(), 'esteira-gancho-')); });
  after(() => { rmSync(raiz, { recursive: true, force: true }); });

  let execucoes = 0;
  /** sha: o commit que o portão conferiu; por padrão, o topo da main do repositório de teste, de onde a obra partiu. */
  function rodarGancho({ repo, branch, cwd, evento = 'Stop', erro, base = 'main', sha = gitEm(repo)(['rev-parse', BASE]) }) {
    execucoes += 1;
    const resumo = join(raiz, `resumo-${execucoes}.md`);
    writeFileSync(resumo, '');
    const env = { ...process.env, ESTEIRA_OBRA_BRANCH: branch, ESTEIRA_OBRA_BASE: base, ESTEIRA_OBRA_SHA: sha,
      CLAUDE_PROJECT_DIR: repo, GITHUB_STEP_SUMMARY: resumo, ESTEIRA_GIT_PROTOCOLOS: 'https,file' };
    delete env.GITHUB_WORKSPACE;
    const entrada = JSON.stringify({ hook_event_name: evento, ...(erro ? { error: erro } : {}) });
    execFileSync(process.execPath, [SCRIPT], { cwd, env, input: entrada, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    return readFileSync(resumo, 'utf8');
  }

  it('envia a branch mesmo com a sessão parada numa subpasta (o "cd test" que quebrava o caminho relativo)', () => {
    const { repo, git, gitRemoto, branch } = montar(raiz, 'subpasta');
    mkdirSync(join(repo, 'test'));
    commitar(git, repo, 'test/x.txt', 'x\n');
    const resumo = rodarGancho({ repo, branch, cwd: join(repo, 'test') });
    assert.equal(topoRemoto(gitRemoto, branch), git(['rev-parse', 'HEAD']));
    assert.match(resumo, /foi enviada ao GitHub/);
  });

  it('conta o que ficou sem commit, sem listar nomes', () => {
    const { repo, git, branch } = montar(raiz, 'pendente');
    commitar(git, repo, 'b.txt', 'b\n');
    writeFileSync(join(repo, 'nao-commitado-segredo.txt'), 'x\n');
    const resumo = rodarGancho({ repo, branch, cwd: repo });
    assert.match(resumo, /1 arquivo\(s\) ficaram sem commit/);
    assert.doesNotMatch(resumo, /nao-commitado-segredo/);
  });

  it('o resumo da recusa por segredo diz o formato, nunca o trecho', () => {
    const { repo, git, gitRemoto, branch } = montar(raiz, 'resumo-segredo');
    commitar(git, repo, 'config.js', `const chave = '${TOKEN_FALSO}';\n`);
    const resumo = rodarGancho({ repo, branch, cwd: repo });
    assert.ok(resumo.includes(`NÃO foi enviada: ${ENVIOS.recusado_segredo} (formato: token do GitHub).`), resumo);
    assert.equal(resumo.includes(TOKEN_FALSO.slice(4, 20)), false);
    assert.equal(topoRemoto(gitRemoto, branch), '');
  });

  it('StopFailure não envia e registra o tipo do erro', () => {
    const { repo, git, gitRemoto, branch } = montar(raiz, 'falha-api');
    commitar(git, repo, 'c.txt', 'c\n');
    const resumo = rodarGancho({ repo, branch, cwd: repo, evento: 'StopFailure', erro: 'rate_limit' });
    assert.equal(topoRemoto(gitRemoto, branch), '');
    assert.match(resumo, /limite de uso da assinatura/);
    assert.match(resumo, /não foi enviada/);
  });

  it('recusa quando o .git é um link para outra pasta', () => {
    const { repo, gitRemoto, branch } = montar(raiz, 'gitlink-simbolico');
    const movido = join(raiz, 'gitlink-simbolico-movido.git');
    renameSync(join(repo, '.git'), movido);
    symlinkSync(movido, join(repo, '.git'));
    const resumo = rodarGancho({ repo, branch, cwd: repo });
    assert.match(resumo, /não é uma pasta/);
    assert.equal(topoRemoto(gitRemoto, branch), '');
  });

  it('recusa quando o .git não é uma pasta do repositório', () => {
    const { repo, gitRemoto, branch } = montar(raiz, 'gitfile');
    const movido = join(raiz, 'gitfile-movido.git');
    renameSync(join(repo, '.git'), movido);
    writeFileSync(join(repo, '.git'), `gitdir: ${movido}\n`);
    const resumo = rodarGancho({ repo, branch, cwd: repo });
    assert.match(resumo, /não é uma pasta/);
    assert.equal(topoRemoto(gitRemoto, branch), '');
  });

  it('sem ESTEIRA_OBRA_BRANCH não faz nada e não quebra', () => {
    const env = { ...process.env, ESTEIRA_OBRA_BRANCH: '' };
    execFileSync(process.execPath, [SCRIPT], { cwd: raiz, env, input: '{}', stdio: ['pipe', 'pipe', 'pipe'] });
  });
});

describe('enviar-obra: textos e regras', () => {
  it('a regra de nome de branch é a mesma de caminhos.mjs', () => {
    assert.equal(REGEX_REF.source, REGEX_REF_CAMINHOS.source);
  });
  it('a branch da esteira é a mesma regra do lib (cópia: o gancho roda sozinho, fora do núcleo)', () => {
    assert.equal(REGEX_BRANCH_ESTEIRA.source, REGEX_BRANCH_ESTEIRA_LIB.source);
    assert.equal(REGEX_BRANCH_ESTEIRA.flags, REGEX_BRANCH_ESTEIRA_LIB.flags);
    assert.equal(PREFIXO_BRANCH, PREFIXO_BRANCH_LIB);
  });
  it('a regra do sha é a mesma de caminhos.mjs', () => {
    assert.equal(REGEX_SHA.source, REGEX_SHA_CAMINHOS.source);
    assert.equal(REGEX_SHA.flags, REGEX_SHA_CAMINHOS.flags);
  });
  it('o gancho só importa módulos do node e o ./segredos.mjs, que não importa nada (os dois vão juntos para a pasta do gancho)', () => {
    const texto = readFileSync(SCRIPT, 'utf8');
    const origens = [...texto.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    assert.ok(origens.includes('./segredos.mjs'), 'o gancho importa a busca do segredos.mjs');
    for (const origem of origens) assert.match(origem, /^(node:[a-z_]+|\.\/segredos\.mjs)$/, origem);
    assert.doesNotMatch(texto, /\bimport\s*\(/);
    assert.doesNotMatch(readFileSync(SEGREDOS, 'utf8'), /\bfrom\s+['"]|\bimport\s*\(|\brequire\s*\(/);
  });
  it('a cópia dos dois arquivos roda de outra pasta; só o enviar-obra.mjs nem carrega', () => {
    const pasta = mkdtempSync(join(tmpdir(), 'esteira-copia-'));
    try {
      mkdirSync(join(pasta, 'gancho'));
      const copia = join(pasta, 'gancho', 'enviar-obra.mjs');
      copyFileSync(SCRIPT, copia);
      const temp = join(pasta, 'temp');
      const rodarCopia = () => spawnSync(process.execPath, [copia], {
        cwd: pasta, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'StopFailure', error: 'rate_limit' }),
        env: { ...process.env, RUNNER_TEMP: temp, ESTEIRA_OBRA_BRANCH: '' },
      });
      const sozinho = rodarCopia();
      assert.notEqual(sozinho.status, 0);
      assert.match(sozinho.stderr, /segredos\.mjs/);
      copyFileSync(SEGREDOS, join(pasta, 'gancho', 'segredos.mjs'));
      const juntos = rodarCopia();
      assert.equal(juntos.status, 0, juntos.stderr);
      assert.equal(readFileSync(join(temp, 'esteira-gancho', 'resultado'), 'utf8'), 'erro_api=rate_limit\n');
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  });
  it('o gancho roda também chamado por um atalho (link simbólico) no caminho', () => {
    const pasta = mkdtempSync(join(tmpdir(), 'esteira-atalho-'));
    try {
      const atalho = join(pasta, 'scripts');
      symlinkSync(dirname(SCRIPT), atalho);
      const temp = join(pasta, 'temp');
      const r = spawnSync(process.execPath, [join(atalho, 'enviar-obra.mjs')], {
        cwd: pasta, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'StopFailure', error: 'rate_limit' }),
        env: { ...process.env, RUNNER_TEMP: temp, ESTEIRA_OBRA_BRANCH: '' },
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(readFileSync(join(temp, 'esteira-gancho', 'resultado'), 'utf8'), 'erro_api=rate_limit\n');
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  });
  it('erro de rede numa branch com 401 no nome não vira "credencial"', () => {
    const gitFn = gitFalso({
      branch: 'esteira/401-algo',
      push: () => {
        const erro = new Error('Command failed: git push --quiet origin HEAD:refs/heads/esteira/401-algo');
        erro.stderr = "fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com";
        throw erro;
      },
    });
    const r = enviarObra({ branch: 'esteira/401-algo', base: BASE, sha: SHA_FALSO, gitFn });
    assert.equal(r.status, 'falhou');
    assert.match(r.motivo, /sem conexão/);
  });
  it('todo tipo de erro que o Claude Code informa tem frase', () => {
    for (const tipo of ['rate_limit', 'authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'billing_error',
      'invalid_request', 'model_not_found', 'server_error', 'max_output_tokens', 'cloud_credential_error', 'unknown', 'overloaded']) {
      assert.ok(ERROS_DA_API[tipo], tipo);
    }
    assert.match(linhaDoResumo({ evento: 'StopFailure', erro: 'tipo-novo', branch: 'b' }), /erro desconhecido/);
  });
  it('resumo do Stop: enviado ou não, com o motivo', () => {
    assert.match(linhaDoResumo({ evento: 'Stop', branch: 'b', resultado: { status: 'enviado' } }), /foi enviada/);
    assert.match(linhaDoResumo({ evento: 'Stop', branch: 'b', resultado: { status: 'falhou', motivo: 'o runner ficou sem conexão com o GitHub' } }),
      /NÃO foi enviada: o runner ficou sem conexão/);
  });
});

// O passo final do job lê o resultado do gancho de um arquivo em $RUNNER_TEMP/esteira-gancho, só com códigos.
describe('enviar-obra: códigos no arquivo de resultado', () => {
  let raiz;
  before(() => { raiz = mkdtempSync(join(tmpdir(), 'esteira-codigos-')); });
  after(() => { rmSync(raiz, { recursive: true, force: true }); });

  let n = 0;
  /**
   * base null = sem a variável ESTEIRA_OBRA_BASE no ambiente. sha: o commit que o portão conferiu; por padrão, o topo
   * da main do repositório de teste (de onde a obra partiu); null tira a variável. script: o gancho que roda.
   */
  function rodar({ repo, branch = '', evento = 'Stop', erro, token, base = BASE, sha, script = SCRIPT }) {
    n += 1;
    const temp = join(raiz, `temp-${n}`);
    mkdirSync(join(temp, 'esteira-gancho'), { recursive: true });
    if (token !== undefined) writeFileSync(join(temp, 'esteira-gancho', 'token'), token);
    const env = { ...process.env, ESTEIRA_OBRA_BRANCH: branch, ESTEIRA_OBRA_BASE: base, RUNNER_TEMP: temp,
      ESTEIRA_GIT_PROTOCOLOS: 'https,file' };
    if (base === null) delete env.ESTEIRA_OBRA_BASE;
    const conferido = sha === undefined && repo ? gitEm(repo)(['rev-parse', BASE]) : sha;
    if (typeof conferido === 'string') env.ESTEIRA_OBRA_SHA = conferido;
    else delete env.ESTEIRA_OBRA_SHA;
    if (repo) env.CLAUDE_PROJECT_DIR = repo;
    delete env.GITHUB_WORKSPACE;
    delete env.GITHUB_STEP_SUMMARY;
    const entrada = JSON.stringify({ hook_event_name: evento, ...(erro ? { error: erro } : {}) });
    execFileSync(process.execPath, [script], { cwd: repo ?? raiz, env, input: entrada, stdio: ['pipe', 'pipe', 'pipe'] });
    const arquivo = join(temp, 'esteira-gancho', 'resultado');
    return existsSync(arquivo) ? readFileSync(arquivo, 'utf8') : '';
  }

  it('Stop com envio: envio=enviado', () => {
    const { repo, git, branch } = montar(raiz, 'codigo-enviado');
    commitar(git, repo, 'b.txt', 'b\n');
    assert.equal(rodar({ repo, branch }), 'envio=enviado\n');
  });

  it('StopFailure sem branch (triagem) ainda registra o erro da API', () => {
    assert.equal(rodar({ evento: 'StopFailure', erro: 'rate_limit' }), 'erro_api=rate_limit\n');
  });

  it('tipo de erro desconhecido ou com caractere estranho vira unknown', () => {
    assert.equal(rodar({ evento: 'StopFailure', erro: 'x\nenvio=enviado' }), 'erro_api=unknown\n');
  });

  it('Stop sem branch não grava nada', () => {
    assert.equal(rodar({}), '');
  });

  it('o .git que não é pasta grava envio=recusado_git', () => {
    const { repo, branch } = montar(raiz, 'codigo-gitfile');
    const movido = join(raiz, 'codigo-gitfile-movido.git');
    renameSync(join(repo, '.git'), movido);
    writeFileSync(join(repo, '.git'), `gitdir: ${movido}\n`);
    assert.equal(rodar({ repo, branch }), 'envio=recusado_git\n');
  });

  it('sem ESTEIRA_OBRA_BASE, ou com a base vazia ou da esteira: envio=recusado_base e nada sai', () => {
    const { repo, git, gitRemoto, branch } = montar(raiz, 'codigo-sem-base');
    commitar(git, repo, 'b.txt', 'b\n');
    for (const base of [null, '', '   ', 'esteira/1-x', 'Esteira']) {
      assert.equal(rodar({ repo, branch, base }), 'envio=recusado_base\n', String(base));
    }
    assert.equal(topoRemoto(gitRemoto, branch), '');
  });

  it('branch fora de esteira/<n>-<slug> (a feature/ de antes): envio=recusado_branch e nada sai', () => {
    const { repo, git, gitRemoto, branch } = montar(raiz, 'codigo-feature', 'feature/2-contador');
    commitar(git, repo, 'b.txt', 'b\n');
    assert.equal(rodar({ repo, branch }), 'envio=recusado_branch\n');
    assert.equal(topoRemoto(gitRemoto, branch), '');
  });

  it('sem ESTEIRA_OBRA_SHA, fora do formato ou fora da história da branch: envio=recusado_sha e nada sai', () => {
    const { repo, git, gitRemoto, branch } = montar(raiz, 'codigo-sem-sha');
    commitar(git, repo, 'b.txt', 'b\n');
    for (const sha of [null, '', '   ', 'abc', 'f'.repeat(40)]) {
      assert.equal(rodar({ repo, branch, sha }), 'envio=recusado_sha\n', String(sha));
    }
    assert.equal(topoRemoto(gitRemoto, branch), '');
  });

  it('a cópia dos dois arquivos varre como o original: segredo no envio grava envio=recusado_segredo', () => {
    const { repo, git, gitRemoto, branch } = montar(raiz, 'codigo-segredo');
    commitar(git, repo, 'config.js', `const chave = '${TOKEN_FALSO}';\n`);
    const copia = join(raiz, 'copia-do-gancho');
    mkdirSync(copia);
    copyFileSync(SCRIPT, join(copia, 'enviar-obra.mjs'));
    copyFileSync(SEGREDOS, join(copia, 'segredos.mjs'));
    assert.equal(rodar({ repo, branch, script: join(copia, 'enviar-obra.mjs') }), 'envio=recusado_segredo\n');
    assert.equal(topoRemoto(gitRemoto, branch), '');
  });

  it('registrarCodigo só aceita chave e valor no formato de código', () => {
    const temp = join(raiz, 'direto');
    const env = { RUNNER_TEMP: temp };
    registrarCodigo('envio', 'enviado', env);
    registrarCodigo('envio', 'com espaço', env);
    registrarCodigo('Envio', 'enviado', env);
    registrarCodigo('envio', 'x'.repeat(41), env);
    assert.equal(readFileSync(join(temp, 'esteira-gancho', 'resultado'), 'utf8'), 'envio=enviado\n');
    registrarCodigo('envio', 'enviado', {});
  });

  it('todo código de envio tem frase, e o erro do push vira código', () => {
    const codigos = ['enviado', 'falhou_regras', 'falhou_nao_ff', 'falhou_credencial', 'falhou_rede', 'falhou',
      'recusado_base', 'recusado_branch', 'recusado_sha', 'recusado_git', 'recusado_merge', 'recusado_grande',
      'recusado_segredo', 'saiu_da_branch'];
    for (const codigo of codigos) {
      assert.match(codigo, /^[a-z_]{1,40}$/);
      assert.ok(ENVIOS[codigo], codigo);
    }
    assert.deepEqual(Object.keys(ENVIOS).sort(), [...codigos].sort());
    assert.equal(ENVIOS.recusado_base, 'a base da obra não veio ou não é válida');
    assert.equal(ENVIOS.recusado_sha, 'o commit que o portão conferiu não veio ou não está na história da branch; nada foi enviado');
    assert.ok(ENVIOS.recusado_grande.includes(`(mais de ${TETO_DA_VARREDURA / 1024 / 1024} MiB)`), 'a frase diz o teto de verdade');
    assert.equal(ENVIOS.recusado_branch, 'a branch da obra não é uma branch da esteira (no formato esteira/12-titulo)');
    // As frases vão para o comentário de pausa (markdown): nada que vire tag ou some na página.
    for (const [codigo, frase] of Object.entries(ENVIOS)) assert.doesNotMatch(frase, /[<>`]/, codigo);
    assert.equal(codigoDoErroPush('remote: error: GH013: Repository rule violations found'), 'falhou_regras');
    assert.equal(codigoDoErroPush(' ! [rejected] HEAD -> x (non-fast-forward)'), 'falhou_nao_ff');
    assert.equal(codigoDoErroPush('fatal: Authentication failed'), 'falhou_credencial');
    assert.equal(codigoDoErroPush('Could not resolve host: github.com'), 'falhou_rede');
    assert.equal(codigoDoErroPush('???'), 'falhou');
  });

  it('o token de envio só entra no ambiente do push', () => {
    const chamadas = [];
    const gitFn = gitFalso({ branch: 'esteira/3-x', chamadas });
    const r = enviarObra({ branch: 'esteira/3-x', base: BASE, sha: SHA_FALSO, gitFn, envPush: { GH_TOKEN: 'ghs_abc' } });
    assert.equal(r.codigo, 'enviado');
    const push = chamadas.filter((c) => c.args.includes('push'));
    assert.equal(push.length, 1);
    assert.deepEqual(push[0].extra, { GH_TOKEN: 'ghs_abc' });
    for (const c of chamadas.filter((x) => !x.args.includes('push'))) {
      assert.ok(c.extra === undefined || Object.keys(c.extra).length === 0, c.args.join(' '));
    }
  });

  it('tokenDeEnvio lê o arquivo do gancho e recusa conteúdo fora do formato', () => {
    const temp = join(raiz, 'token');
    mkdirSync(join(temp, 'esteira-gancho'), { recursive: true });
    const arquivo = join(temp, 'esteira-gancho', 'token');
    assert.equal(tokenDeEnvio({ RUNNER_TEMP: temp }), '');
    writeFileSync(arquivo, `ghs_${'a'.repeat(36)}\n`);
    assert.equal(tokenDeEnvio({ RUNNER_TEMP: temp }), `ghs_${'a'.repeat(36)}`);
    // O formato de 2026, ghs_<id da App>_<JWT> (uns 520 caracteres, com o ponto e o hífen do JWT), montado em pedaços.
    const novo = `gh${'s'}_1234567_${'Ab-9_x'.repeat(6)}.${'cD_8-y'.repeat(63)}.${'Ef9-_z'.repeat(14)}`;
    writeFileSync(arquivo, `${novo}\n`);
    assert.equal(tokenDeEnvio({ RUNNER_TEMP: temp }), novo);
    writeFileSync(arquivo, 'x'.repeat(4096));
    assert.equal(tokenDeEnvio({ RUNNER_TEMP: temp }), 'x'.repeat(4096));
    for (const ruim of ['token com espaço e quebra\nde linha', 'x'.repeat(4097), 'x'.repeat(19), `-${novo}`, `.${novo}`,
      `${novo}=`, `${novo}/x`]) {
      writeFileSync(arquivo, ruim);
      assert.equal(tokenDeEnvio({ RUNNER_TEMP: temp }), '', JSON.stringify(ruim.slice(0, 30)));
    }
    assert.equal(tokenDeEnvio({}), '');
  });
});
