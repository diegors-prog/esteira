import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REGEX_REF, argumentosDoDiff, lerListaDeArquivos, motivoBranchAusente, motivoDaConferencia, motivoNaoConseguiu,
} from '../caminhos.mjs';
import { topoMudou } from '../ajuste.mjs';
import { CONFIG } from './fixtures.mjs';

const SCRIPT = fileURLToPath(new URL('../caminhos.mjs', import.meta.url));

/** Token falso montado na hora: o texto do teste não tem nada com cara de segredo. */
const TOKEN_FALSO = `gh${'p'}_${'a'.repeat(30)}`;

describe('caminhos: motivo quando a branch não chegou ao GitHub', () => {
  it('sem saída do Claude: diz que nem o envio automático funcionou', () => {
    assert.equal(motivoBranchAusente('esteira/2-x', ''),
      'a branch esteira/2-x não chegou ao GitHub, nem pelo envio automático do fim da obra (veja o resumo da execução, na aba Summary)');
  });
  it('o Claude disse que não conseguiu: vale o resumo dele', () => {
    const saida = JSON.stringify({ status: 'nao_consegui', resumo: 'Os testes não rodam\nporque falta X.' });
    assert.equal(motivoBranchAusente('esteira/2-x', saida), 'o Claude não conseguiu implementar: Os testes não rodam porque falta X.');
  });
  it('resumo com cara de segredo não vai para o comentário (mas o "não consegui" continua valendo)', () => {
    const saida = JSON.stringify({ status: 'nao_consegui', resumo: `token ${TOKEN_FALSO}` });
    const m = motivoBranchAusente('esteira/2-x', saida);
    assert.equal(m, 'o Claude disse que não conseguiu implementar (veja o resumo da execução, na aba Summary)');
    assert.doesNotMatch(m, /ghp_/);
  });
  it('status pronto não troca o motivo, e saída estragada não quebra', () => {
    assert.match(motivoBranchAusente('b', JSON.stringify({ status: 'pronto', resumo: 'feito' })), /não chegou ao GitHub/);
    assert.match(motivoBranchAusente('b', '{estragado'), /não chegou ao GitHub/);
  });
});

describe('caminhos: a resposta do Claude', () => {
  it('"nao_consegui" vira o motivo; qualquer outra coisa não', () => {
    assert.match(motivoNaoConseguiu(JSON.stringify({ status: 'nao_consegui', resumo: 'faltou acesso ao X' })),
      /^o Claude não conseguiu implementar: faltou acesso ao X$/);
    assert.equal(motivoNaoConseguiu(JSON.stringify({ status: 'nao_consegui' })), 'o Claude disse que não conseguiu implementar (veja o resumo da execução, na aba Summary)');
    for (const outra of ['', '{estragado', 'null', '[]', JSON.stringify({ status: 'pronto' }), JSON.stringify({ status: 'parcial', resumo: 'x' })]) {
      assert.equal(motivoNaoConseguiu(outra), '', outra);
    }
  });
  it('resumo longo é cortado em 300', () => {
    const m = motivoNaoConseguiu(JSON.stringify({ status: 'nao_consegui', resumo: 'a'.repeat(1000) }));
    assert.ok(Array.from(m).length <= 300);
  });
});

describe('caminhos: decisão depois do diff', () => {
  const naoConseguiu = JSON.stringify({ status: 'nao_consegui', resumo: 'faltou X' });
  it('sem caminho protegido e sem "nao_consegui": segue', () => {
    assert.equal(motivoDaConferencia({ branch: 'b', proibidos: [], saidaTexto: JSON.stringify({ status: 'pronto' }) }), '');
    assert.equal(motivoDaConferencia({ branch: 'b' }), '');
  });
  it('caminho protegido vence e o alerta nunca some, mesmo com "nao_consegui"', () => {
    const m = motivoDaConferencia({ branch: 'b', proibidos: ['.github/workflows/ci.yml'], saidaTexto: naoConseguiu });
    assert.equal(m, 'a branch b mexeu em caminho protegido: .github/workflows/ci.yml; o Claude não conseguiu implementar: faltou X');
  });
  it('lista longa resume e o texto cabe em 300', () => {
    const proibidos = Array.from({ length: 6 }, (_, i) => `.github/${'x'.repeat(80)}${i}.yml`);
    const m = motivoDaConferencia({ branch: 'b', proibidos, saidaTexto: naoConseguiu });
    assert.match(m, /mexeu em caminho protegido/);
    assert.ok(Array.from(m).length <= 300);
  });
  it('mais de 3: mostra os 3 primeiros e conta o resto', () => {
    const m = motivoDaConferencia({ branch: 'b', proibidos: ['.github/a', '.github/b', '.github/c', '.github/d', '.github/e'] });
    assert.equal(m, 'a branch b mexeu em caminho protegido: .github/a, .github/b, .github/c (+2)');
  });
  it('o nome cru do git vai para o comentário por nomeSeguro: acento legível, nada de quebra, marcador ou menção', () => {
    const m = motivoDaConferencia({
      branch: 'esteira/2-x',
      proibidos: ['.claude/é/x', 'docs/CLAUDE.md', '.github/a\nb <!-- x -->@dono.yml'],
    });
    assert.equal(m, 'a branch esteira/2-x mexeu em caminho protegido: ".claude/é/x", docs/CLAUDE.md, '
      + '".github/a\\nb \\u003c\\u0021-- x --\\u003e\\u0040dono.yml"');
    assert.ok(!m.includes('\n') && !m.includes('<') && !m.includes('>') && !m.includes('@'), m);
  });
  it('sem caminho protegido, o "nao_consegui" do Claude vira o motivo', () => {
    assert.equal(motivoDaConferencia({ branch: 'b', proibidos: [], saidaTexto: naoConseguiu }), 'o Claude não conseguiu implementar: faltou X');
  });
});

describe('caminhos: leitura da lista do git e nomes de branch', () => {
  it('o diff pede nomes crus (-z, core.quotePath=false) e sem juntar renomeação', () => {
    assert.deepEqual(argumentosDoDiff('trunk', 'esteira/2-x'), [
      '-c', 'core.quotePath=false', 'diff', '--name-only', '-z', '--no-renames', 'origin/trunk...origin/esteira/2-x', '--',
    ]);
  });
  it('lê a saída separada por NUL, cada nome como está (acento, espaço, aspas, tabulação e quebra de linha)', () => {
    assert.deepEqual(lerListaDeArquivos('src/a.js\0.github/x.yml\0'), ['src/a.js', '.github/x.yml']);
    assert.deepEqual(lerListaDeArquivos('lib/ação.js\0 com espaço \0linha\nnova.js\0a"b\tc\0'),
      ['lib/ação.js', ' com espaço ', 'linha\nnova.js', 'a"b\tc']);
    assert.deepEqual(lerListaDeArquivos('a\0\0b\0'), ['a', 'b']);
  });
  it('saída vazia é lista vazia', () => {
    assert.deepEqual(lerListaDeArquivos(''), []);
    assert.deepEqual(lerListaDeArquivos(undefined), []);
    assert.deepEqual(lerListaDeArquivos(null), []);
  });
  it('saída sem NUL no fim não veio com -z: lança, em vez de virar um nome só', () => {
    for (const texto of ['src/a.js\n.github/x.yml\n', 'src/a.js', 'a\0b']) {
      assert.throws(() => lerListaDeArquivos(texto), /^Error: a lista do git diff não veio separada por NUL \(falta o -z\)$/, JSON.stringify(texto));
    }
  });
  it('branch válida não vira opção do git nem faixa de commits', () => {
    assert.match('trunk', REGEX_REF);
    assert.match('esteira/12-filtro-de-concluidas', REGEX_REF);
    assert.doesNotMatch('--output=x', REGEX_REF);
    assert.doesNotMatch('trunk..HEAD', REGEX_REF);
    assert.doesNotMatch('esteira/12 x', REGEX_REF);
    assert.doesNotMatch('', REGEX_REF);
  });
});

const IDENTIDADE = ['-c', 'user.name=Teste', '-c', 'user.email=teste@exemplo.invalid', '-c', 'commit.gpgsign=false'];

/** Saídas gravadas por escreverSaida (nome<<DELIMITADOR ... DELIMITADOR). */
function lerSaidas(texto) {
  const saidas = {};
  const linhas = texto.split('\n');
  for (let i = 0; i < linhas.length; i++) {
    const m = /^([A-Za-z_][A-Za-z0-9_-]*)<<(ESTEIRA_[0-9a-f-]+)$/.exec(linhas[i]);
    if (!m) continue;
    const valor = [];
    for (i += 1; i < linhas.length && linhas[i] !== m[2]; i++) valor.push(linhas[i]);
    saidas[m[1]] = valor.join('\n');
  }
  return saidas;
}

describe('caminhos pelo CLI de verdade (git real, remoto local)', () => {
  // A base é a do fixture (trunk), não a de sempre. Cada branch sai da base com os arquivos dela.
  const BRANCHES = {
    'esteira/2-x': ['.claude/é/x', '.github/a\nb.yml', 'package.json', 'lib/package.json', 'src/ok.js', 'src/ação.js'],
    'esteira/3-y': ['src/ação.js', 'src/a"b\tc.js', 'src/linha\nnova.js', 'docs/notas de uso.md'],
  };
  let raiz;
  let repo;
  let vazia;
  let saidas = 0;

  before(() => {
    raiz = mkdtempSync(join(tmpdir(), 'esteira-caminhos-'));
    const remoto = join(raiz, 'remoto.git');
    repo = join(raiz, 'repo');
    vazia = join(raiz, 'vazia');
    mkdirSync(vazia);
    execFileSync('git', ['init', '--quiet', '--bare', remoto]);
    execFileSync('git', ['init', '--quiet', '--initial-branch=trunk', repo]);
    const git = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const commitar = (nomes) => {
      for (const nome of nomes) {
        mkdirSync(dirname(join(repo, nome)), { recursive: true });
        writeFileSync(join(repo, nome), 'conteúdo\n');
      }
      git(['add', '-A']);
      git([...IDENTIDADE, 'commit', '--quiet', '-m', 'muda']);
    };
    commitar(['README.md']);
    git(['remote', 'add', 'origin', remoto]);
    git(['push', '--quiet', 'origin', 'trunk']);
    for (const [branch, nomes] of Object.entries(BRANCHES)) {
      git(['checkout', '--quiet', '-b', branch, 'trunk']);
      commitar(nomes);
      git(['push', '--quiet', 'origin', branch]);
    }
    git(['checkout', '--quiet', 'trunk']);
  });
  after(() => { rmSync(raiz, { recursive: true, force: true }); });

  /** config null = sem a variável ESTEIRA_CONFIG no ambiente. */
  function rodar(args, { cwd = repo, config = JSON.stringify(CONFIG) } = {}) {
    saidas += 1;
    const arquivo = join(raiz, `saida-${saidas}.txt`);
    writeFileSync(arquivo, '');
    const env = { ...process.env, GITHUB_OUTPUT: arquivo };
    for (const nome of ['ESTEIRA_CONFIG', 'SAIDA', 'GITHUB_STEP_SUMMARY']) delete env[nome];
    if (config !== null) env.ESTEIRA_CONFIG = config;
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env, encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, saidas: lerSaidas(readFileSync(arquivo, 'utf8')) };
  }

  it('nome acentuado em .claude/, quebra de linha em .github/ e o extra do config: sai 1, com os nomes por nomeSeguro', () => {
    const r = rodar(['trunk', 'esteira/2-x']);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.saidas.proibidos, '".claude/é/x",".github/a\\nb.yml",package.json');
    const motivo = 'a branch esteira/2-x mexeu em caminho protegido: ".claude/é/x", ".github/a\\nb.yml", package.json';
    assert.equal(r.saidas.motivo, motivo);
    assert.ok(r.stderr.includes(`::error::${motivo}\n`), r.stderr);
  });

  it('nomes com acento, aspas, tabulação e quebra de linha fora dos protegidos: sai 0 e conta cada nome uma vez', () => {
    const r = rodar(['trunk', 'esteira/3-y']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.saidas.proibidos, '');
    assert.equal(r.saidas.motivo, undefined);
    assert.ok(r.stdout.includes('4 arquivo(s) alterado(s) em esteira/3-y; nenhum caminho protegido'), r.stdout);
  });

  it('os extras vêm do ESTEIRA_CONFIG: "docs/**" protegido barra a mesma branch', () => {
    const config = JSON.stringify({ ...CONFIG, caminhos: { editaveis: ['lib/**', 'README.md'], protegidos: ['docs/**'] } });
    const r = rodar(['trunk', 'esteira/3-y'], { config });
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.saidas.proibidos, '"docs/notas de uso.md"');
    assert.equal(r.saidas.motivo, 'a branch esteira/3-y mexeu em caminho protegido: "docs/notas de uso.md"');
  });

  it('sem ESTEIRA_CONFIG: falha antes do git, sem motivo público', () => {
    const r = rodar(['trunk', 'esteira/2-x'], { cwd: vazia, config: null });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes('::error::ESTEIRA_CONFIG vazio: este passo precisa da saída config do decidir'), r.stderr);
    assert.deepEqual(r.saidas, {});
  });
});

describe('ajuste: o topo da branch mudou?', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  it('só com os dois sha conhecidos e diferentes', () => {
    assert.equal(topoMudou(a, b), true);
    assert.equal(topoMudou(a, a), false);
    assert.equal(topoMudou('', b), false);
    assert.equal(topoMudou(a, undefined), false);
  });
});
