// Os modelos do que vai no repositório alvo (modelos/), fora os chamadores (chamadores.test.mjs) e o config.json
// (config.test.mjs): o esteira-pin.yml, a CI mínima, o ruleset, os blocos do CODEOWNERS e do CLAUDE.md, o
// Dependabot, o actionlint, o formulário de ideia e o contexto. Eles precisam fechar entre si e com o núcleo: o
// ruleset passa no portão das obras com os checks do config.json, a CI tem o nome e os jobs que o config.json cita, e
// o esteira-pin roda de verdade (bash, com um git falso no PATH) contra os chamadores preenchidos.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { validarConfig } from '../config.mjs';
import { LABELS, PROTEGIDOS_EM_QUALQUER_PASTA, PROTEGIDOS_RAIZ, regrasFaltandoNaBase } from '../lib.mjs';
import {
  RAIZ, chaveDoJob, chaveDoTopo, corposRun, jobs, ler, passos, permissoesDoJob, usos, valorNoPasso,
} from './yaml-texto.mjs';

const CONFIG = validarConfig(JSON.parse(ler('modelos/config.json'))).config;

/** Todos os arquivos de modelos/, relativos à pasta. */
function arquivosDosModelos(pasta = join(RAIZ, 'modelos')) {
  return readdirSync(pasta, { withFileTypes: true }).flatMap((d) => (
    d.isDirectory() ? arquivosDosModelos(join(pasta, d.name)) : [relative(join(RAIZ, 'modelos'), join(pasta, d.name))]
  )).sort();
}

/** O uses: de um passo do núcleo, para conferir que os modelos fixam as mesmas versões. */
function usesDoNucleo(prefixo) {
  const achado = usos(ler('.github/workflows/ci.yml')).find((u) => u.alvo.startsWith(prefixo));
  assert.ok(achado, `a CI do núcleo não usa ${prefixo}`);
  return `${achado.alvo}${achado.resto}`;
}

/** As linhas de uma chave de topo, sem a primeira, com o recuo tirado: o bloco do on:, por exemplo. */
const blocoDoTopo = (texto, chave) => (chaveDoTopo(texto, chave) ?? []).slice(1).map((l) => l.trim()).filter(Boolean);

describe('modelos: a lista', () => {
  it('modelos/ tem os chamadores, o config e os arquivos do alvo, e nada mais', () => {
    assert.deepEqual(arquivosDosModelos(), [
      'CLAUDE.md.bloco',
      'CODEOWNERS.bloco',
      'actionlint.yaml',
      'chamadores/esteira-ajustar.yml',
      'chamadores/esteira-corrigir-ci.yml',
      'chamadores/esteira-guarda.yml',
      'chamadores/esteira-implementar.yml',
      'chamadores/esteira-triagem.yml',
      'ci-minima/node.yml',
      'config.json',
      'contexto.md',
      'dependabot.yml',
      'esteira-ideia.yml',
      'esteira-pin.yml',
      'ruleset-main.json',
    ]);
  });

  it('nenhum ${{ dentro de run: nos workflows dos modelos', () => {
    for (const arquivo of ['modelos/esteira-pin.yml', 'modelos/ci-minima/node.yml']) {
      for (const { corpo, numero } of corposRun(ler(arquivo))) {
        assert.ok(!corpo.includes('${{'), `${arquivo}:${numero}`);
      }
    }
  });
});

describe('modelos/esteira-pin.yml: o texto', () => {
  const texto = ler('modelos/esteira-pin.yml');
  const lista = jobs(texto);

  it('roda no push (e à mão), nunca no pull_request', () => {
    assert.deepEqual(blocoDoTopo(texto, 'on'), ['push:', 'workflow_dispatch:']);
  });

  it('topo sem permissões e um job só, esteira-pin (o nome do check), só com contents: read', () => {
    assert.match(texto, /^permissions: \{\}\s*$/m);
    assert.deepEqual([...lista.keys()], ['esteira-pin']);
    assert.deepEqual(permissoesDoJob(lista.get('esteira-pin')), { contents: 'read' });
    assert.ok(CONFIG.ci.checks.includes('esteira-pin'));
  });

  it('o checkout é o mesmo do núcleo, fixado pelo SHA, sem credencial persistida', () => {
    const [checkout] = passos(lista.get('esteira-pin'));
    const uses = usos(checkout.join('\n'))[0];
    assert.equal(`${uses.alvo}${uses.resto}`, usesDoNucleo('actions/checkout@'));
    assert.ok(checkout.some((l) => /^\s+persist-credentials: false\s*$/.test(l)));
  });

  it('nenhum segredo, nenhuma variável e nenhum token: só o git ls-remote público', () => {
    const semComentarios = texto.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');
    assert.doesNotMatch(semComentarios, /secrets\.|vars\.|github\.token|GITHUB_TOKEN|GH_TOKEN/);
  });
});

// O comportamento: o bloco do run: de verdade, num repositório de mentira com os 5 chamadores dos modelos preenchidos,
// o esteira-pin.yml e um git falso que responde o ls-remote.
describe('modelos/esteira-pin.yml: o comportamento', () => {
  const NUCLEO = 'https://github.com/diegors-prog/esteira';
  const SHA = 'a'.repeat(40);
  const OUTRO = 'b'.repeat(40);
  const OBJETO_DA_TAG = 'c'.repeat(40);
  const NOMES = ['triagem', 'implementar', 'ajustar', 'corrigir-ci', 'guarda'];
  const TAG_SIMPLES = `${SHA}\trefs/tags/v0.1.0\n`;
  const TAG_ANOTADA = `${OBJETO_DA_TAG}\trefs/tags/v0.1.0\n${SHA}\trefs/tags/v0.1.0^{}\n`;

  const corpo = corposRun(ler('modelos/esteira-pin.yml')).map((r) => r.corpo).join('\n');
  const pasta = mkdtempSync(join(tmpdir(), 'esteira-pin-'));
  after(() => rmSync(pasta, { recursive: true, force: true }));

  // O git falso: só o ls-remote do núcleo, que grava os argumentos e devolve GIT_FALSO_SAIDA (ou falha como a rede).
  const bin = join(pasta, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), [
    '#!/bin/sh',
    'printf "%s\\n" "$@" > "$GIT_FALSO_ARGS"',
    '[ "$1" = ls-remote ] || { echo "git falso: $1" >&2; exit 2; }',
    '[ -z "${GIT_FALSO_FALHA:-}" ] || { echo "fatal: unable to access" >&2; exit 128; }',
    'printf "%s" "$GIT_FALSO_SAIDA"',
    '',
  ].join('\n'));
  chmodSync(join(bin, 'git'), 0o755);
  const script = join(pasta, 'esteira-pin.sh');
  writeFileSync(script, `${corpo}\n`);

  /** Os chamadores dos modelos, preenchidos como o instalador faz. */
  const chamador = (nome, sha = SHA, versao = 'v0.1.0') => ler(`modelos/chamadores/esteira-${nome}.yml`)
    .replaceAll('{{SHA}}', sha).replaceAll('{{VERSAO}}', versao).replaceAll('{{BASE}}', 'main').replaceAll('{{CI}}', 'CI');

  let contador = 0;

  /** Monta um repositório com os arquivos (nome → texto; null tira o arquivo) e roda o bloco do run: nele. */
  function rodar({ trocar = {}, saida = TAG_SIMPLES, falha = false } = {}) {
    contador += 1;
    const repo = join(pasta, `repo-${contador}`);
    const workflows = join(repo, '.github/workflows');
    mkdirSync(workflows, { recursive: true });
    const arquivos = {
      ...Object.fromEntries(NOMES.map((nome) => [`esteira-${nome}.yml`, chamador(nome)])),
      'esteira-pin.yml': ler('modelos/esteira-pin.yml'),
      'ci.yml': ler('modelos/ci-minima/node.yml'),
      ...trocar,
    };
    for (const [nome, conteudo] of Object.entries(arquivos)) {
      if (conteudo !== null) writeFileSync(join(workflows, nome), conteudo);
    }
    const args = join(repo, 'args.txt');
    const r = spawnSync('bash', ['-e', script], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
        GIT_FALSO_ARGS: args,
        GIT_FALSO_SAIDA: saida,
        ...(falha ? { GIT_FALSO_FALHA: '1' } : {}),
      },
    });
    let argumentos = null;
    try {
      argumentos = readFileSync(args, 'utf8').trimEnd().split('\n');
    } catch {
      // o git não foi chamado
    }
    return { status: r.status, saida: `${r.stdout}${r.stderr}`, argumentos };
  }

  it('passa com os 5 chamadores no commit de uma tag simples, pedindo as duas linhas da tag pelo nome', () => {
    const r = rodar();
    assert.equal(r.status, 0, r.saida);
    assert.match(r.saida, /Os 5 chamadores apontam para v0\.1\.0 \(a{40}\), o commit da tag oficial do núcleo\./);
    assert.deepEqual(r.argumentos, ['ls-remote', NUCLEO, 'refs/tags/v0.1.0', 'refs/tags/v0.1.0^{}']);
  });

  it('numa tag anotada, vale o commit (a linha ^{}), nunca o objeto da tag', () => {
    assert.equal(rodar({ saida: TAG_ANOTADA }).status, 0);
    const objeto = Object.fromEntries(NOMES.map((nome) => [`esteira-${nome}.yml`, chamador(nome, OBJETO_DA_TAG)]));
    const r = rodar({ trocar: objeto, saida: TAG_ANOTADA });
    assert.equal(r.status, 1);
    assert.match(r.saida, /::error::c{40} não é o commit da tag v0\.1\.0 do núcleo \(a{40}\)/);
  });

  it('o próprio esteira-pin.yml e a CI não contam como uso do núcleo', () => {
    assert.match(ler('modelos/esteira-pin.yml'), /diegors-prog\/esteira\//);
    assert.equal(rodar().status, 0);
  });

  it('recusa chamador faltando, uses repetido, outro dono e outro workflow do núcleo', () => {
    const casos = [
      [{ 'esteira-guarda.yml': null }, '::error file=.github/workflows/esteira-guarda.yml::chamador não encontrado'],
      [{ 'esteira-triagem.yml': `${chamador('triagem')}\n  outro:\n    uses: diegors-prog/esteira/.github/workflows/esteira-triagem.yml@${SHA} # v0.1.0\n` },
        '::error file=.github/workflows/esteira-triagem.yml::esperava 1 uses do núcleo, achei 2'],
      [{ 'esteira-ajustar.yml': chamador('ajustar').replace('uses: diegors-prog/esteira/', 'uses: Diegors-Prog/Esteira/') },
        '::error file=.github/workflows/esteira-ajustar.yml::o uses precisa ser diegors-prog/esteira/.github/workflows/esteira-ajustar.yml@<SHA de 40> # vX.Y.Z'],
      [{ 'esteira-triagem.yml': chamador('triagem').replace('esteira-triagem.yml@', 'esteira-implementar.yml@') },
        '::error file=.github/workflows/esteira-triagem.yml::o uses precisa ser'],
    ];
    for (const [trocar, esperado] of casos) {
      const r = rodar({ trocar });
      assert.equal(r.status, 1, esperado);
      assert.ok(r.saida.includes(esperado), `${esperado}\n${r.saida}`);
      assert.equal(r.argumentos, null, 'não consulta a tag com um chamador errado');
    }
  });

  it('recusa uses sem SHA de 40, sem a versão em comentário ou com versão fora de vX.Y.Z', () => {
    const variantes = [
      chamador('guarda').replace(`@${SHA} # v0.1.0`, '@v0.1.0'),
      chamador('guarda').replace(`@${SHA} # v0.1.0`, `@${SHA}`),
      chamador('guarda').replace(`@${SHA} # v0.1.0`, `@${SHA.slice(0, 39)} # v0.1.0`),
      chamador('guarda', SHA, 'v0.1.0-rc.1'),
      chamador('guarda', SHA, 'v0.1'),
      chamador('guarda').replace(`@${SHA} # v0.1.0`, `@${SHA} # v0.1.0 (atual)`),
      chamador('guarda').replace(`@${SHA} # v0.1.0`, `@${SHA}  # v0.1.0`),
    ];
    for (const texto of variantes) {
      const r = rodar({ trocar: { 'esteira-guarda.yml': texto } });
      assert.equal(r.status, 1, texto);
      assert.match(r.saida, /::error file=\.github\/workflows\/esteira-guarda\.yml::o uses precisa ser/);
    }
  });

  it('os 5 no mesmo commit e na mesma versão', () => {
    for (const trocar of [
      { 'esteira-corrigir-ci.yml': chamador('corrigir-ci', OUTRO) },
      { 'esteira-guarda.yml': chamador('guarda', SHA, 'v0.1.1') },
    ]) {
      const r = rodar({ trocar });
      assert.equal(r.status, 1);
      assert.match(r.saida, /os 5 chamadores precisam do mesmo commit e da mesma versão/);
    }
  });

  it('nenhum outro workflow usa o núcleo, com ou sem aspas, em qualquer caixa', () => {
    const outros = [
      `jobs:\n  x:\n    uses: diegors-prog/esteira/.github/workflows/esteira-implementar.yml@${OUTRO} # v0.1.0\n`,
      'jobs:\n  x:\n    uses: "diegors-prog/esteira/.github/workflows/esteira-triagem.yml@main"\n',
      "jobs:\n  x:\n    steps:\n      - uses: 'DIEGORS-PROG/ESTEIRA/acoes/avisar@main'\n",
    ];
    for (const texto of outros) {
      const r = rodar({ trocar: { 'outro.yaml': texto } });
      assert.equal(r.status, 1, texto);
      assert.match(r.saida, /::error file=\.github\/workflows\/outro\.yaml::só os 5 chamadores da esteira podem usar o núcleo/);
    }
  });

  it('versão que não existe, falha da consulta e commit que não é o da tag reprovam', () => {
    let r = rodar({ saida: '' });
    assert.equal(r.status, 1);
    assert.match(r.saida, /::error::a versão v0\.1\.0 não existe no núcleo/);
    r = rodar({ saida: `${SHA}\trefs/tags/v0.1.0-rc.1\n${SHA}\trefs/tags/outro/v0.1.0\n` });
    assert.equal(r.status, 1, 'só vale o nome exato da tag');
    // O ls-remote casa o padrão pelo fim do nome: uma branch (que anda) ou outra tag terminadas no nome da tag também
    // voltam. Só a linha com o nome exato vale.
    r = rodar({ saida: `${SHA}\trefs/heads/x/refs/tags/v0.1.0\n` });
    assert.equal(r.status, 1, 'uma branch terminada no nome da tag não é a tag');
    assert.match(r.saida, /::error::a versão v0\.1\.0 não existe no núcleo/);
    r = rodar({ saida: `${OUTRO}\trefs/tags/v0.1.0\n${SHA}\trefs/tags/x/refs/tags/v0.1.0^{}\n` });
    assert.equal(r.status, 1, 'o ^{} de outra tag não é o desta');
    assert.match(r.saida, /::error::a{40} não é o commit da tag v0\.1\.0 do núcleo \(b{40}\)/);
    r = rodar({ falha: true });
    assert.equal(r.status, 1);
    assert.match(r.saida, /::error::não consegui consultar as tags do núcleo; rode o check de novo/);
    assert.doesNotMatch(r.saida, /não existe/, 'para na falha da consulta, com uma mensagem só');
    r = rodar({ saida: `${OUTRO}\trefs/tags/v0.1.0\n` });
    assert.equal(r.status, 1);
    assert.match(r.saida, /::error::a{40} não é o commit da tag v0\.1\.0 do núcleo \(b{40}\)/);
  });
});

describe('modelos/ci-minima/node.yml', () => {
  const texto = ler('modelos/ci-minima/node.yml');
  const lista = jobs(texto);

  it('o nome é o ci.workflow do config.json, e os jobs são os ci.checks (fora o esteira-pin)', () => {
    assert.match(texto, new RegExp(`^name: ${CONFIG.ci.workflow}\\s*$`, 'm'));
    assert.deepEqual([...lista.keys()], CONFIG.ci.checks.filter((c) => c !== 'esteira-pin'));
  });

  it('roda no push de qualquer branch (inclusive esteira/**) e à mão, nunca no pull_request', () => {
    assert.deepEqual(blocoDoTopo(texto, 'on'), ['push:', 'workflow_dispatch:']);
  });

  it('topo sem permissões, jobs só com contents: read, e as actions iguais às do núcleo', () => {
    assert.match(texto, /^permissions: \{\}\s*$/m);
    for (const [nome, linhas] of lista) assert.deepEqual(permissoesDoJob(linhas), { contents: 'read' }, nome);
    const fixados = usos(texto).map((u) => `${u.alvo}${u.resto}`);
    assert.deepEqual(fixados, [usesDoNucleo('actions/checkout@'), usesDoNucleo('actions/setup-node@')]);
    assert.match(texto, /^\s+persist-credentials: false\s*$/m);
  });

  it('o Node é o stack.node do config.json, e os testes rodam pelo verificacao.teste', () => {
    const lista2 = passos(lista.get('testes'));
    const node = lista2.find((p) => (valorNoPasso(p, 'uses') ?? '').startsWith('actions/setup-node@'));
    assert.equal(valorNoPasso(node, 'node-version'), `"${CONFIG.stack.node}"`);
    assert.equal(valorNoPasso(lista2.at(-1), 'run'), CONFIG.verificacao.teste);
  });

  it('o job tem timeout', () => {
    for (const [nome, linhas] of lista) assert.ok(chaveDoJob(linhas, 'timeout-minutes'), nome);
  });
});

describe('modelos/ruleset-main.json', () => {
  const ruleset = JSON.parse(ler('modelos/ruleset-main.json'));
  const regras = ruleset.rules.map((r) => ({ type: r.type, parameters: r.parameters }));

  it('protege a branch padrão e está ativo', () => {
    assert.equal(ruleset.target, 'branch');
    assert.equal(ruleset.enforcement, 'active');
    assert.deepEqual(ruleset.conditions, { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } });
  });

  it('passa no portão das obras com os ci.checks do config.json (nada falta)', () => {
    assert.deepEqual(regrasFaltandoNaBase(regras, CONFIG.ci.checks), []);
  });

  it('exige exatamente os ci.checks do config.json, todos presos à fonte GitHub Actions', () => {
    const { required_status_checks: checks } = ruleset.rules.find((r) => r.type === 'required_status_checks').parameters;
    assert.deepEqual(checks.map((c) => c.context), CONFIG.ci.checks);
    for (const c of checks) assert.equal(c.integration_id, 15368, c.context);
  });

  it('sem a aprovação extra para PR sem autor (hoje só vale para o Copilot; prevenção se o GitHub estender a outras Apps)', () => {
    const { parameters } = ruleset.rules.find((r) => r.type === 'pull_request');
    assert.equal(parameters.require_extra_approval_for_unattributed_changes, false);
    assert.equal(parameters.require_code_owner_review, true);
  });

  it('sem bypass no modelo: o bypass do admin, só em PR, é posto à mão (INSTALAR.md)', () => {
    assert.deepEqual(ruleset.bypass_actors, []);
  });
});

describe('modelos/CODEOWNERS.bloco', () => {
  const linhas = ler('modelos/CODEOWNERS.bloco').trimEnd().split('\n');
  const regras = linhas.filter((l) => l.trim() && !l.startsWith('#'));

  it('entre os marcadores da esteira, para ir no fim do CODEOWNERS', () => {
    assert.equal(linhas[0], '# esteira:inicio');
    assert.equal(linhas.at(-1), '# esteira:fim');
  });

  it('uma regra para cada protegido fixo do núcleo, na ordem do lib, sempre com o dono', () => {
    const esperado = [
      ...PROTEGIDOS_RAIZ.map((p) => `/${p}`),
      ...PROTEGIDOS_EM_QUALQUER_PASTA,
    ].map((p) => `${p} @{{DONO}}`);
    assert.deepEqual(regras, esperado);
  });

  it('só o marcador {{DONO}}', () => {
    assert.deepEqual([...new Set(ler('modelos/CODEOWNERS.bloco').match(/\{\{[A-Z]+\}\}/g))], ['{{DONO}}']);
  });
});

describe('modelos/dependabot.yml', () => {
  const texto = ler('modelos/dependabot.yml');

  it('github-actions, com o núcleo num grupo só (1 PR para os 5 chamadores) e sem esperar o cooldown', () => {
    assert.match(texto, /^\s+- package-ecosystem: github-actions\s*$/m);
    assert.match(texto, /^\s+esteira:\n\s+patterns: \["diegors-prog\/esteira\/\*"\]\s*$/m);
    assert.match(texto, /^\s+exclude-patterns: \["diegors-prog\/esteira\/\*"\]\s*$/m);
    assert.match(texto, /^\s+cooldown:\n\s+default-days: 3\n\s+exclude: \["diegors-prog\/esteira\/\*"\]\s*$/m);
  });

  it('em 0.x, só patch do núcleo: minor e major ficam de fora', () => {
    assert.match(texto, /- dependency-name: "diegors-prog\/esteira\/\*"\n\s+update-types: \["version-update:semver-major", "version-update:semver-minor"\]/);
  });
});

describe('modelos: formulário, actionlint, contexto e CLAUDE.md', () => {
  it('o formulário de ideia põe o label esteira:ideia, que é um label da esteira', () => {
    assert.match(ler('modelos/esteira-ideia.yml'), /^labels: \["esteira:ideia"\]\s*$/m);
    assert.ok(LABELS.some((l) => l.nome === 'esteira:ideia'));
  });

  it('o actionlint só ignora a chave queue da fila dos chamadores', () => {
    const ignores = ler('modelos/actionlint.yaml').split('\n').filter((l) => /^\s+- '/.test(l)).map((l) => l.trim());
    assert.deepEqual(ignores, [`- 'unexpected key "queue" for "concurrency" section'`]);
    for (const nome of ['triagem', 'implementar', 'ajustar', 'corrigir-ci']) {
      assert.match(ler(`modelos/chamadores/esteira-${nome}.yml`), /queue: max/, nome);
    }
  });

  it('o bloco do CLAUDE.md fica entre os marcadores da esteira', () => {
    const linhas = ler('modelos/CLAUDE.md.bloco').trimEnd().split('\n');
    assert.equal(linhas[0], '<!-- esteira:inicio -->');
    assert.equal(linhas.at(-1), '<!-- esteira:fim -->');
  });

  it('o contexto tem as seções que a triagem procura (o produto e o que está fora do escopo)', () => {
    const titulos = ler('modelos/contexto.md').split('\n').filter((l) => l.startsWith('## '));
    assert.deepEqual(titulos, ['## O que é', '## Para quem', '## Como é feito', '## Restrições', '## Fora do escopo']);
  });
});
