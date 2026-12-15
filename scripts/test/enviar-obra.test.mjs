import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ENVIOS, ERROS_DA_API, PREFIXO_BRANCH, REGEX_BRANCH_ESTEIRA, REGEX_REF, baseValida, classificarErroPush, codigoDoErroPush,
  configBlindada, contarPendentes, enviarObra, gitBlindado, linhaDoResumo, protocolosDoAmbiente, registrarCodigo,
  tokenDeEnvio,
} from '../enviar-obra.mjs';
import { REGEX_REF as REGEX_REF_CAMINHOS } from '../caminhos.mjs';
import { PREFIXO_BRANCH as PREFIXO_BRANCH_LIB, REGEX_BRANCH_ESTEIRA as REGEX_BRANCH_ESTEIRA_LIB } from '../lib.mjs';

const SCRIPT = fileURLToPath(new URL('../enviar-obra.mjs', import.meta.url));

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
  return { repo, remoto, git, gitRemoto: gitNoRemoto(remoto), branch };
}

function commitar(git, repo, arquivo, conteudo) {
  writeFileSync(join(repo, arquivo), conteudo);
  git(['add', arquivo]);
  git([...IDENTIDADE, 'commit', '--quiet', '-m', `muda ${arquivo}`]);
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
    const { repo, git, gitRemoto, branch } = montar(raiz, 'com-commits');
    commitar(git, repo, 'b.txt', 'b\n');
    const r = enviarObra({ branch, base: BASE, gitFn: git });
    assert.deepEqual(r, { status: 'enviado', codigo: 'enviado' });
    assert.equal(topoRemoto(gitRemoto, branch), git(['rev-parse', 'HEAD']));
  });

  it('a base é só conferida: qualquer base válida do config serve, e o envio vai para a branch da obra', () => {
    const { repo, git, gitRemoto, branch } = montar(raiz, 'outra-base');
    commitar(git, repo, 'b.txt', 'b\n');
    assert.equal(enviarObra({ branch, base: 'trunk', gitFn: git }).status, 'enviado');
    assert.equal(topoRemoto(gitRemoto, branch), git(['rev-parse', 'HEAD']));
    assert.equal(topoRemoto(gitRemoto, 'trunk'), '');
  });

  it('envia mesmo sem commit novo: a branch existir separa "não mudou nada" de "o envio falhou"', () => {
    const { git, gitRemoto, branch } = montar(raiz, 'sem-commits');
    assert.equal(enviarObra({ branch, base: BASE, gitFn: git }).status, 'enviado');
    assert.equal(topoRemoto(gitRemoto, branch), topoRemoto(gitRemoto, BASE));
  });

  it('é idempotente: enviar de novo o mesmo topo dá certo', () => {
    const { repo, git, branch } = montar(raiz, 'duas-vezes');
    commitar(git, repo, 'c.txt', 'c\n');
    assert.equal(enviarObra({ branch, base: BASE, gitFn: git }).status, 'enviado');
    assert.equal(enviarObra({ branch, base: BASE, gitFn: git }).status, 'enviado');
  });

  it('não envia se o Claude saiu da branch da obra', () => {
    const { git, gitRemoto, branch } = montar(raiz, 'outra-branch');
    git(['checkout', '--quiet', BASE]);
    const r = enviarObra({ branch, base: BASE, gitFn: git });
    assert.deepEqual(r, { status: 'recusado', codigo: 'saiu_da_branch', motivo: ENVIOS.saiu_da_branch });
    assert.equal(topoRemoto(gitRemoto, branch), '');
  });

  it('branch que mudou no GitHub: recusa sem force push e diz por quê, sem a saída do git', () => {
    const { repo, git, gitRemoto, branch } = montar(raiz, 'divergente');
    commitar(git, repo, 'd.txt', 'd\n');
    assert.equal(enviarObra({ branch, base: BASE, gitFn: git }).status, 'enviado');
    const topoAntes = topoRemoto(gitRemoto, branch);
    git(['reset', '--quiet', '--hard', 'HEAD~1']);
    commitar(git, repo, 'e.txt', 'e\n');
    const r = enviarObra({ branch, base: BASE, gitFn: git });
    assert.equal(r.status, 'falhou');
    assert.match(r.motivo, /mudou no GitHub/);
    assert.doesNotMatch(r.motivo, /remoto|\.git|To /);
    assert.equal(topoRemoto(gitRemoto, branch), topoAntes);
  });

  it('nenhum hook do repositório roda no envio', () => {
    const { repo, git, gitRemoto, branch } = montar(raiz, 'com-hook');
    const marca = join(raiz, 'hook-rodou');
    const hook = join(repo, '.git', 'hooks', 'pre-push');
    writeFileSync(hook, `#!/bin/sh\ntouch "${marca}"\nexit 1\n`);
    chmodSync(hook, 0o755);
    commitar(git, repo, 'f.txt', 'f\n');
    assert.equal(enviarObra({ branch, base: BASE, gitFn: git }).status, 'enviado');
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
      'push.recurseSubmodules=no', 'protocol.allow=never', 'protocol.https.allow=always']) {
      assert.ok(texto.includes(item), `falta ${item}`);
    }
    assert.doesNotMatch(texto, /protocol\.file/);
    assert.deepEqual(protocolosDoAmbiente({}), ['https']);
    assert.deepEqual(protocolosDoAmbiente({ ESTEIRA_GIT_PROTOCOLOS: 'https, file' }), ['https', 'file']);
    assert.deepEqual(protocolosDoAmbiente({ ESTEIRA_GIT_PROTOCOLOS: 'ext::sh -c x' }), ['https']);
  });

  it('em produção (só https) o envio para um remoto local é recusado', () => {
    const { repo, git, gitRemoto, branch } = montar(raiz, 'so-https');
    commitar(git, repo, 'p.txt', 'p\n');
    assert.equal(enviarObra({ branch, base: BASE, gitFn: gitBlindado(repo) }).status, 'falhou');
    assert.equal(topoRemoto(gitRemoto, branch), '');
  });

  it('não executa o fsmonitor de um repositório aninhado plantado no índice', (t) => {
    const { repo, git, gitRemoto, branch } = montar(raiz, 'aninhado');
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
    assert.equal(enviarObra({ branch, base: BASE, gitFn }).status, 'enviado');
    assert.equal(existsSync(marca), false, 'o git blindado executou o fsmonitor do repositório aninhado');
    assert.equal(topoRemoto(gitRemoto, branch), git(['rev-parse', 'HEAD']));
  });

  it('um .git/commondir plantado não troca a configuração usada no envio', (t) => {
    const { repo, git, gitRemoto, branch } = montar(raiz, 'commondir');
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
    assert.equal(enviarObra({ branch, base: BASE, gitFn }).status, 'enviado');
    assert.equal(existsSync(marca), false, 'o git blindado seguiu o commondir plantado');
    assert.equal(topoRemoto(gitRemoto, branch), gitFn(['rev-parse', 'HEAD']));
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
  function rodarGancho({ repo, branch, cwd, evento = 'Stop', erro, base = 'main' }) {
    execucoes += 1;
    const resumo = join(raiz, `resumo-${execucoes}.md`);
    writeFileSync(resumo, '');
    const env = { ...process.env, ESTEIRA_OBRA_BRANCH: branch, ESTEIRA_OBRA_BASE: base, CLAUDE_PROJECT_DIR: repo,
      GITHUB_STEP_SUMMARY: resumo, ESTEIRA_GIT_PROTOCOLOS: 'https,file' };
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
  it('o gancho só importa módulos do node (é copiado sozinho para a pasta do gancho)', () => {
    const texto = readFileSync(SCRIPT, 'utf8');
    const origens = [...texto.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    assert.ok(origens.length >= 1, 'nenhum import achado');
    for (const origem of origens) assert.match(origem, /^node:/, origem);
    assert.doesNotMatch(texto, /\bimport\s*\(/);
  });
  it('erro de rede numa branch com 401 no nome não vira "credencial"', () => {
    const gitFn = (args) => {
      if (args[0] === 'rev-parse') return 'esteira/401-algo';
      const erro = new Error('Command failed: git push --quiet origin HEAD:refs/heads/esteira/401-algo');
      erro.stderr = "fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com";
      throw erro;
    };
    const r = enviarObra({ branch: 'esteira/401-algo', base: BASE, gitFn });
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
  /** base null = sem a variável ESTEIRA_OBRA_BASE no ambiente. */
  function rodar({ repo, branch = '', evento = 'Stop', erro, token, base = BASE }) {
    n += 1;
    const temp = join(raiz, `temp-${n}`);
    mkdirSync(join(temp, 'esteira-gancho'), { recursive: true });
    if (token !== undefined) writeFileSync(join(temp, 'esteira-gancho', 'token'), token);
    const env = { ...process.env, ESTEIRA_OBRA_BRANCH: branch, ESTEIRA_OBRA_BASE: base, RUNNER_TEMP: temp,
      ESTEIRA_GIT_PROTOCOLOS: 'https,file' };
    if (base === null) delete env.ESTEIRA_OBRA_BASE;
    if (repo) env.CLAUDE_PROJECT_DIR = repo;
    delete env.GITHUB_WORKSPACE;
    delete env.GITHUB_STEP_SUMMARY;
    const entrada = JSON.stringify({ hook_event_name: evento, ...(erro ? { error: erro } : {}) });
    execFileSync(process.execPath, [SCRIPT], { cwd: repo ?? raiz, env, input: entrada, stdio: ['pipe', 'pipe', 'pipe'] });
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
    for (const codigo of ['enviado', 'falhou_regras', 'falhou_nao_ff', 'falhou_credencial', 'falhou_rede', 'falhou',
      'recusado_base', 'recusado_branch', 'recusado_git', 'recusado_segredo', 'saiu_da_branch']) {
      assert.match(codigo, /^[a-z_]{1,40}$/);
      assert.ok(ENVIOS[codigo], codigo);
    }
    assert.equal(ENVIOS.recusado_base, 'a base da obra não veio ou não é válida');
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
    const gitFn = (args, extra) => {
      chamadas.push({ args, extra });
      return args[0] === 'rev-parse' ? 'esteira/3-x' : '';
    };
    const r = enviarObra({ branch: 'esteira/3-x', base: BASE, gitFn, envPush: { GH_TOKEN: 'ghs_abc' } });
    assert.equal(r.codigo, 'enviado');
    assert.equal(chamadas[0].extra, undefined);
    assert.deepEqual(chamadas[1].extra, { GH_TOKEN: 'ghs_abc' });
  });

  it('tokenDeEnvio lê o arquivo do gancho e recusa conteúdo fora do formato', () => {
    const temp = join(raiz, 'token');
    mkdirSync(join(temp, 'esteira-gancho'), { recursive: true });
    const arquivo = join(temp, 'esteira-gancho', 'token');
    assert.equal(tokenDeEnvio({ RUNNER_TEMP: temp }), '');
    writeFileSync(arquivo, `ghs_${'a'.repeat(36)}\n`);
    assert.equal(tokenDeEnvio({ RUNNER_TEMP: temp }), `ghs_${'a'.repeat(36)}`);
    writeFileSync(arquivo, 'token com espaço e quebra\nde linha');
    assert.equal(tokenDeEnvio({ RUNNER_TEMP: temp }), '');
    assert.equal(tokenDeEnvio({}), '');
  });
});
