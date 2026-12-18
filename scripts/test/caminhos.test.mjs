import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REGEX_REF, REGEX_SHA, argumentosDasBases, argumentosDoDiff, argumentosDoDiffDesde, argumentosDoLog,
  commitsComFechamento, foraDaListaBranca, lerCommits, lerListaDeArquivos, motivoBranchAusente, motivoDasBases,
  motivoDaConferencia, motivoDoDesde, motivoDosFechamentos, motivoNaoConseguiu,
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
    assert.equal(motivoBranchAusente('esteira/2-x', saida), 'o Claude não conseguiu terminar a obra: Os testes não rodam porque falta X.');
  });
  it('resumo com cara de segredo não vai para o comentário (mas o "não consegui" continua valendo)', () => {
    const saida = JSON.stringify({ status: 'nao_consegui', resumo: `token ${TOKEN_FALSO}` });
    const m = motivoBranchAusente('esteira/2-x', saida);
    assert.equal(m, 'o Claude disse que não conseguiu terminar a obra (veja o resumo da execução, na aba Summary)');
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
      /^o Claude não conseguiu terminar a obra: faltou acesso ao X$/);
    assert.equal(motivoNaoConseguiu(JSON.stringify({ status: 'nao_consegui' })), 'o Claude disse que não conseguiu terminar a obra (veja o resumo da execução, na aba Summary)');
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
    assert.equal(m, 'a branch b mexeu em caminho protegido: .github/workflows/ci.yml; o Claude não conseguiu terminar a obra: faltou X');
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
    assert.equal(motivoDaConferencia({ branch: 'b', proibidos: [], saidaTexto: naoConseguiu }), 'o Claude não conseguiu terminar a obra: faltou X');
  });
});

describe('caminhos: uma base de merge só', () => {
  const sha = (letra) => letra.repeat(40);
  const MOTIVO_DUAS = 'a branch esteira/2-x tem 2 bases de merge com trunk; '
    + 'a conferência de caminhos precisa de uma só (refaça a obra a partir da base)';

  it('as bases vêm do git merge-base --all, com os mesmos refs do diff', () => {
    assert.deepEqual(argumentosDasBases('trunk', 'esteira/2-x'), ['merge-base', '--all', 'origin/trunk', 'origin/esteira/2-x']);
  });
  it('exatamente um commit: segue', () => {
    assert.equal(motivoDasBases({ base: 'trunk', branch: 'esteira/2-x', saida: `${sha('a')}\n` }), '');
  });
  it('duas ou mais bases, ou nenhuma: o motivo diz quantas e a conferência não segue', () => {
    assert.equal(motivoDasBases({ base: 'trunk', branch: 'esteira/2-x', saida: `${sha('a')}\n${sha('b')}\n` }), MOTIVO_DUAS);
    assert.match(motivoDasBases({ base: 'trunk', branch: 'b', saida: `${sha('a')}\n${sha('b')}\n${sha('c')}\n` }),
      /^a branch b tem 3 bases de merge com trunk;/);
    for (const saida of ['', '\n', undefined, null]) {
      assert.match(motivoDasBases({ base: 'trunk', branch: 'b', saida }), /^a branch b tem 0 bases de merge com trunk;/);
    }
  });
  it('os nomes vão para comentário público por nomeSeguro, e o texto cabe em 300', () => {
    const m = motivoDasBases({ base: 'trunk', branch: 'www.exemplo.com', saida: '' });
    assert.ok(m.startsWith('a branch "www') && !m.includes('www.'), m);
    const longo = motivoDasBases({ base: `b/${'x'.repeat(198)}`, branch: `esteira/1-${'y'.repeat(190)}`, saida: '' });
    assert.ok(Array.from(longo).length <= 300, longo);
  });
});

describe('caminhos: leitura da lista do git e nomes de branch', () => {
  it('o diff pede nomes crus (-z, core.quotePath=false), sem juntar renomeação e com todo submódulo', () => {
    assert.deepEqual(argumentosDoDiff('trunk', 'esteira/2-x'), [
      '-c', 'core.quotePath=false', 'diff', '--name-only', '-z', '--no-renames', '--ignore-submodules=none',
      'origin/trunk...origin/esteira/2-x', '--',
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

describe('caminhos: commit com palavra de fechamento na mensagem', () => {
  const [A, B, C, D] = ['a', 'b', 'c', 'd'].map((letra) => letra.repeat(40));

  it('argumentosDoLog: os commits da rodada com sha e mensagem, NUL no fim de cada um, sem assinatura nem cor', () => {
    assert.deepEqual(argumentosDoLog('origin/trunk', 'esteira/2-x'), ['-c', 'log.showSignature=false', 'log', '-z',
      '--no-color', '--encoding=UTF-8', '--format=%H%n%B', 'origin/trunk..origin/esteira/2-x', '--']);
    assert.equal(argumentosDoLog(A, 'esteira/2-x').at(-2), `${A}..origin/esteira/2-x`);
  });

  it('lerCommits: sha e mensagem de cada registro; saída vazia é lista vazia', () => {
    assert.deepEqual(lerCommits(''), []);
    assert.deepEqual(lerCommits(`${A}\nprimeiro\n\ncorpo\n\0${B}\nsegundo\n\0`), [
      { sha: A, mensagem: 'primeiro\n\ncorpo\n' }, { sha: B, mensagem: 'segundo\n' }]);
    assert.deepEqual(lerCommits(`${A}\0`), [{ sha: A, mensagem: '' }]);
  });

  it('lerCommits fecha na dúvida: sem NUL no fim, ou um registro que não começa por um sha completo, lança', () => {
    assert.throws(() => lerCommits(`${A}\nprimeiro\n`), /falta o -z/);
    // Uma mensagem com NUL no meio partiria o registro: o pedaço de depois não começa por um sha.
    assert.throws(() => lerCommits(`${A}\nantes\0fixes #3\n\0`), /não começa por um sha completo/);
    for (const sha of [A.slice(1), A.toUpperCase(), `${A}x`, '']) {
      assert.throws(() => lerCommits(`${sha}\nx\n\0`), /não começa por um sha completo/, sha);
    }
  });

  it('commitsComFechamento: só os commits cuja mensagem fecharia uma issue, na ordem do git log', () => {
    const commits = [
      { sha: A, mensagem: 'feat: filtro\n\nfixes #3\n' },
      { sha: B, mensagem: 'prefixes #1 e HOTFIX #2\n' },
      { sha: C, mensagem: 'Closes: GH-4' },
      { sha: D, mensagem: 'sem nada' },
    ];
    assert.deepEqual(commitsComFechamento(commits), [A, C]);
    assert.deepEqual(commitsComFechamento([]), []);
    assert.deepEqual(commitsComFechamento(undefined), []);
  });

  it('motivoDosFechamentos: um commit, vários (até 3 e quantos mais), e nunca passa de 300', () => {
    assert.equal(motivoDosFechamentos('esteira/2-x', [A]), 'o commit aaaaaaa da branch esteira/2-x tem palavra de '
      + 'fechamento na mensagem (fixes, closes ou resolves seguido de uma issue): no merge, a mensagem fecharia essa '
      + 'issue; refaça a mensagem sem ela');
    assert.match(motivoDosFechamentos('esteira/2-x', [A, B]), /^os commits aaaaaaa, bbbbbbb da branch esteira\/2-x têm palavra/);
    assert.match(motivoDosFechamentos('esteira/2-x', [A, B, C, D]),
      /^os commits aaaaaaa, bbbbbbb, ccccccc \(\+1\) da branch esteira\/2-x têm palavra/);
    assert.ok(Array.from(motivoDosFechamentos(`e/${'x'.repeat(198)}`, [A, B, C, D])).length <= 300);
  });

  it('motivoDaConferencia: protegido vence, depois fora da lista, depois o fechamento; o "não consegui" vai junto', () => {
    const saidaTexto = JSON.stringify({ status: 'nao_consegui', resumo: 'faltou X' });
    assert.match(motivoDaConferencia({ branch: 'b', proibidos: ['package.json'], fora: ['x'], fechamentos: [A] }),
      /^a branch b mexeu em caminho protegido: package\.json$/);
    assert.match(motivoDaConferencia({ branch: 'b', fora: ['x'], fechamentos: [A] }), /^a branch b mexeu fora dos caminhos editáveis/);
    assert.equal(motivoDaConferencia({ branch: 'b', fechamentos: [A] }), motivoDosFechamentos('b', [A]));
    assert.equal(motivoDaConferencia({ branch: 'b', fechamentos: [A], saidaTexto }),
      `${motivoDosFechamentos('b', [A])}; o Claude não conseguiu terminar a obra: faltou X`);
    assert.equal(motivoDaConferencia({ branch: 'b', saidaTexto }), 'o Claude não conseguiu terminar a obra: faltou X');
    assert.equal(motivoDaConferencia({ branch: 'b' }), '');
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

let execucoes = 0;

/**
 * Roda o caminhos.mjs como o workflow, a partir de cwd, com as saídas num GITHUB_OUTPUT novo dentro de pasta.
 * config null = sem a variável ESTEIRA_CONFIG no ambiente.
 */
function rodarCaminhos(args, { cwd, pasta, config = JSON.stringify(CONFIG) }) {
  execucoes += 1;
  const arquivo = join(pasta, `saida-${execucoes}.txt`);
  writeFileSync(arquivo, '');
  const env = { ...process.env, GITHUB_OUTPUT: arquivo };
  for (const nome of ['ESTEIRA_CONFIG', 'SAIDA', 'GITHUB_STEP_SUMMARY']) delete env[nome];
  if (config !== null) env.ESTEIRA_CONFIG = config;
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, saidas: lerSaidas(readFileSync(arquivo, 'utf8')) };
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
  function rodar(args, { cwd = repo, config } = {}) {
    return rodarCaminhos(args, { cwd, pasta: raiz, config });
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
    const config = JSON.stringify({ ...CONFIG, caminhos: { editaveis: ['src/**', 'docs/*.md'], protegidos: [] } });
    const r = rodar(['trunk', 'esteira/3-y'], { config });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.saidas.proibidos, '');
    assert.equal(r.saidas.fora, '');
    assert.equal(r.saidas.motivo, undefined);
    assert.ok(r.stdout.includes('4 arquivo(s) alterado(s) em esteira/3-y; nenhum caminho protegido nem fora da lista'), r.stdout);
  });

  it('a mesma branch com os editáveis do fixture (lib/** e README.md): sai 1, e cada nome fora sai por nomeSeguro', () => {
    const r = rodar(['trunk', 'esteira/3-y']);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.saidas.proibidos, '');
    assert.equal(r.saidas.fora, '"docs/notas de uso.md","src/a\\u0022b\\tc.js","src/ação.js","src/linha\\nnova.js"');
    assert.equal(r.saidas.motivo,
      'a branch esteira/3-y mexeu fora dos caminhos editáveis do config: "docs/notas de uso.md", "src/a\\u0022b\\tc.js", "src/ação.js" (+1)');
  });

  it('protegido e fora ao mesmo tempo: o motivo é o do protegido, e as duas listas saem', () => {
    const r = rodar(['trunk', 'esteira/2-x']);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.saidas.motivo, /mexeu em caminho protegido/);
    assert.equal(r.saidas.fora, '".claude/é/x",".github/a\\nb.yml",package.json,"src/ação.js",src/ok.js');
  });

  it('argumentos errados: um <desde> que não é sha completo, ou um quarto argumento, nem chegam ao git', () => {
    for (const args of [['trunk', 'esteira/3-y', 'abc'], ['trunk', 'esteira/3-y', 'A'.repeat(40)], ['trunk', 'esteira/3-y', 'HEAD~1'],
      ['trunk', 'esteira/3-y', 'a'.repeat(40), 'x']]) {
      const r = rodar(args);
      assert.equal(r.status, 1, JSON.stringify(args));
      assert.match(r.stderr, /uso: node caminhos\.mjs <base> <branch> \[<desde>\]/, JSON.stringify(args));
      assert.deepEqual(r.saidas, {}, JSON.stringify(args));
    }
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

describe('caminhos pelo CLI de verdade: commit com palavra de fechamento', () => {
  // esteira/4-z: um commit com "fixes #3" no corpo e, depois, um limpo (com "prefixes #1" e "HOTFIX #2", que não
  // fecham). esteira/5-w: só um commit limpo. Os arquivos ficam em lib/, dentro dos editáveis do fixture.
  let raiz;
  let repo;
  const shas = {};

  before(() => {
    raiz = mkdtempSync(join(tmpdir(), 'esteira-fechamento-'));
    const remoto = join(raiz, 'remoto.git');
    repo = join(raiz, 'repo');
    execFileSync('git', ['init', '--quiet', '--bare', remoto]);
    execFileSync('git', ['init', '--quiet', '--initial-branch=trunk', repo]);
    const git = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const commitar = (nome, ...mensagens) => {
      mkdirSync(join(repo, 'lib'), { recursive: true });
      writeFileSync(join(repo, 'lib', nome), `${nome}\n`);
      git(['add', '-A']);
      git([...IDENTIDADE, 'commit', '--quiet', ...mensagens.flatMap((mensagem) => ['-m', mensagem])]);
      return git(['rev-parse', 'HEAD']);
    };
    commitar('base.js', 'base');
    git(['remote', 'add', 'origin', remoto]);
    git(['push', '--quiet', 'origin', 'trunk']);
    git(['checkout', '--quiet', '-b', 'esteira/4-z', 'trunk']);
    shas.fecha = commitar('a.js', 'feat: a', 'Corpo que fixes #3 sem querer.');
    shas.limpo = commitar('b.js', 'feat: b (prefixes #1, HOTFIX #2)');
    git(['push', '--quiet', 'origin', 'esteira/4-z']);
    git(['checkout', '--quiet', '-b', 'esteira/5-w', 'trunk']);
    commitar('c.js', 'feat: c');
    git(['push', '--quiet', 'origin', 'esteira/5-w']);
    git(['checkout', '--quiet', 'trunk']);
  });
  after(() => { rmSync(raiz, { recursive: true, force: true }); });

  const rodar = (args) => rodarCaminhos(args, { cwd: repo, pasta: raiz });

  it('no implementar (sem <desde>), o PR inteiro: o commit com "fixes #3" no corpo trava, com o sha curto', () => {
    const r = rodar(['trunk', 'esteira/4-z']);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.saidas.proibidos, '');
    assert.equal(r.saidas.fora, '');
    assert.equal(r.saidas.fechamentos, shas.fecha.slice(0, 7));
    const motivo = motivoDosFechamentos('esteira/4-z', [shas.fecha]);
    assert.equal(r.saidas.motivo, motivo);
    assert.ok(r.stderr.includes(`::error::${motivo}`), r.stderr);
  });

  it('com <desde> no commit ruim, a rodada é só o commit limpo: sai 0', () => {
    const r = rodar(['trunk', 'esteira/4-z', shas.fecha]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.saidas.fechamentos, '');
    assert.equal(r.saidas.motivo, undefined);
    assert.ok(r.stdout.includes('(1 nesta rodada); nenhum caminho protegido nem fora da lista, '
      + 'e nenhum commit com palavra de fechamento (1 conferido(s))'), r.stdout);
  });

  it('branch sem palavra de fechamento: sai 0', () => {
    const r = rodar(['trunk', 'esteira/5-w']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.saidas.fechamentos, '');
    assert.ok(r.stdout.includes('e nenhum commit com palavra de fechamento (1 conferido(s))'), r.stdout);
  });
});

describe('caminhos pelo CLI de verdade: uma base de merge só, e o submódulo que o .gitmodules manda ignorar', () => {
  // A base (trunk) tem um submódulo em .claude com "ignore = all" no .gitmodules. Cada commit é um dia depois do
  // anterior: com duas bases de merge, o diff de três pontos usa a mais nova (B0), que não vê o que o merge desfaz.
  let raiz;
  let repo;

  before(() => {
    raiz = mkdtempSync(join(tmpdir(), 'esteira-bases-'));
    const remoto = join(raiz, 'remoto.git');
    repo = join(raiz, 'repo');
    execFileSync('git', ['init', '--quiet', '--bare', remoto]);
    execFileSync('git', ['init', '--quiet', '--initial-branch=trunk', repo]);
    let dia = 0;
    const git = (args, env = {}) => execFileSync('git', [...IDENTIDADE, ...args], {
      cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env },
    });
    /** Comando que grava um commit, um dia depois do anterior. */
    const gravar = (args) => {
      dia += 1;
      const data = `2026-11-${String(dia).padStart(2, '0')}T12:00:00Z`;
      git(args, { GIT_AUTHOR_DATE: data, GIT_COMMITTER_DATE: data });
    };
    const commitar = (nomes, mensagem) => {
      for (const nome of nomes) {
        mkdirSync(dirname(join(repo, nome)), { recursive: true });
        writeFileSync(join(repo, nome), `${mensagem}\n`);
      }
      git(['add', '--', ...nomes]);
      gravar(['commit', '--quiet', '-m', mensagem]);
    };

    writeFileSync(join(repo, '.gitmodules'),
      '[submodule ".claude"]\n\tpath = .claude\n\turl = https://exemplo.invalid/skills.git\n\tignore = all\n');
    git(['add', '.gitmodules']);
    git(['update-index', '--add', '--cacheinfo', `160000,${'2'.repeat(40)},.claude`]);
    commitar(['README.md'], 'inicial');
    // O PR que instala CODEOWNERS e a guarda (F1) entra por merge commit; antes, a trunk recebeu B0, mais novo.
    git(['checkout', '--quiet', '-b', 'pr-guarda']);
    commitar(['CODEOWNERS', '.github/workflows/esteira-guarda.yml'], 'F1');
    git(['checkout', '--quiet', 'trunk']);
    commitar(['lib/b.js'], 'B0');
    gravar(['merge', '--quiet', '--no-ff', '-m', 'Merge PR', 'pr-guarda']);
    // A obra junta B0 e F1 com a árvore de B0 (-s ours) e soma um arquivo: são duas bases de merge, e o merge dela
    // com a trunk apagaria CODEOWNERS e a guarda.
    git(['checkout', '--quiet', '-b', 'esteira/8-z', 'trunk~1']);
    git(['merge', '--quiet', '-s', 'ours', '--no-commit', 'pr-guarda']);
    commitar(['lib/obra.js'], 'obra');
    // Os controles têm uma base só: a base avança depois da branch (9-a), e a branch recebe a base por merge, como
    // no "Update branch" do GitHub (10-b).
    git(['checkout', '--quiet', '-b', 'esteira/9-a', 'trunk']);
    commitar(['lib/a.js'], 'a');
    git(['checkout', '--quiet', '-b', 'esteira/10-b', 'trunk']);
    commitar(['lib/c.js'], 'c');
    git(['checkout', '--quiet', 'trunk']);
    commitar(['lib/d.js'], 'a base avança');
    git(['checkout', '--quiet', 'esteira/10-b']);
    gravar(['merge', '--quiet', '--no-ff', '-m', 'Update branch', 'trunk']);
    // A obra troca o gitlink de .claude, que o .gitmodules da base manda ignorar.
    git(['checkout', '--quiet', '-b', 'esteira/4-sub', 'trunk']);
    git(['update-index', '--cacheinfo', `160000,${'1'.repeat(40)},.claude`]);
    commitar(['b.txt'], 'troca o submódulo');
    // Sem ancestral comum com a base.
    git(['checkout', '--quiet', '--orphan', 'esteira/11-orfa']);
    git(['rm', '-r', '--quiet', '--cached', '.']);
    commitar(['z.txt'], 'órfã');
    git(['checkout', '--quiet', '--force', 'trunk']);
    git(['remote', 'add', 'origin', remoto]);
    git(['push', '--quiet', 'origin', 'trunk', 'esteira/8-z', 'esteira/9-a', 'esteira/10-b', 'esteira/4-sub',
      'esteira/11-orfa']);
  });
  after(() => { rmSync(raiz, { recursive: true, force: true }); });

  const rodar = (branch) => rodarCaminhos(['trunk', branch], { cwd: repo, pasta: raiz });
  const motivoDas = (branch, n) => `a branch ${branch} tem ${n} bases de merge com trunk; `
    + 'a conferência de caminhos precisa de uma só (refaça a obra a partir da base)';

  it('histórico cruzado, com duas bases de merge: falha fechado, sem gravar a lista de proibidos', () => {
    const r = rodar('esteira/8-z');
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.saidas.motivo, motivoDas('esteira/8-z', 2));
    assert.ok(r.stderr.includes(`::error::${motivoDas('esteira/8-z', 2)}\n`), r.stderr);
    assert.equal(r.saidas.proibidos, undefined);
    assert.doesNotMatch(r.stdout, /nenhum caminho protegido/);
  });
  it('sem ancestral comum com a base (zero bases): falha fechado do mesmo jeito', () => {
    const r = rodar('esteira/11-orfa');
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.saidas.motivo, motivoDas('esteira/11-orfa', 0));
    assert.equal(r.saidas.proibidos, undefined);
  });
  it('uma base só: a base que avançou depois da branch e a branch atualizada com a base seguem', () => {
    for (const branch of ['esteira/9-a', 'esteira/10-b']) {
      const r = rodar(branch);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.saidas.proibidos, '');
      assert.ok(r.stdout.includes(`1 arquivo(s) alterado(s) em ${branch}; nenhum caminho protegido`), r.stdout);
    }
  });
  it('submódulo com "ignore = all" no .gitmodules da base: a troca do gitlink em .claude aparece e barra a obra', () => {
    const r = rodar('esteira/4-sub');
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.saidas.proibidos, '.claude');
    assert.equal(r.saidas.motivo, 'a branch esteira/4-sub mexeu em caminho protegido: .claude');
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

describe('caminhos: a lista branca dos editáveis', () => {
  it('"*" fica numa pasta, "**" desce; "docs/" é a pasta inteira; nome solto é só na raiz', () => {
    const editaveis = ['lib/*.js', 'src/**', 'docs/', 'README.md'];
    const arquivos = ['lib/a.js', 'lib/x/b.js', 'lib/a.ts', 'src/a/b/c.ts', 'docs/x/y.md', 'docs', 'README.md', 'pkg/README.md'];
    assert.deepEqual(foraDaListaBranca(arquivos, editaveis), ['lib/x/b.js', 'lib/a.ts', 'docs', 'pkg/README.md']);
  });

  it('diferencia maiúsculas: "Lib/a.js" e "readme.md" ficam fora', () => {
    assert.deepEqual(foraDaListaBranca(['Lib/a.js', 'readme.md', 'lib/a.js'], ['lib/**', 'README.md']), ['Lib/a.js', 'readme.md']);
  });

  it('sem editáveis (ou lista que não é lista), tudo fica fora; sem arquivos, nada', () => {
    assert.deepEqual(foraDaListaBranca(['a', 'b/c'], []), ['a', 'b/c']);
    assert.deepEqual(foraDaListaBranca(['a'], undefined), ['a']);
    assert.deepEqual(foraDaListaBranca(['a'], 'a'), ['a']);
    assert.deepEqual(foraDaListaBranca([], ['lib/**']), []);
    assert.deepEqual(foraDaListaBranca(undefined, ['lib/**']), []);
  });

  it('o diff da rodada: de <desde> até o topo, com as mesmas regras do diff do PR', () => {
    const desde = 'c'.repeat(40);
    assert.deepEqual(argumentosDoDiffDesde(desde, 'esteira/7-x'), ['-c', 'core.quotePath=false', 'diff', '--name-only', '-z',
      '--no-renames', '--ignore-submodules=none', desde, 'origin/esteira/7-x', '--']);
    assert.deepEqual(argumentosDoDiffDesde(desde, 'b').slice(0, 7), argumentosDoDiff('a', 'b').slice(0, 7));
  });

  it('REGEX_SHA: só sha completo em minúsculas', () => {
    assert.ok(REGEX_SHA.test('0123456789abcdef0123456789abcdef01234567'));
    for (const ruim of ['', 'abc', 'abcdef0', 'a'.repeat(39), 'A'.repeat(40), `${'a'.repeat(40)}\n`, 'a'.repeat(41), 'HEAD',
      '-a'.repeat(20)]) {
      assert.ok(!REGEX_SHA.test(ruim), JSON.stringify(ruim));
    }
  });

  it('motivo do <desde> fora da história: sha curto e branch por nomeSeguro', () => {
    assert.equal(motivoDoDesde('esteira/7-x', 'abcdef0123456789'.repeat(2) + '01234567'),
      'o topo que o portão conferiu (abcdef012345) não está na história de esteira/7-x; a branch foi reescrita durante a rodada');
    assert.doesNotMatch(motivoDoDesde('esteira/7-x\n@alguem', 'a'.repeat(40)), /\n/);
  });
});

describe('caminhos: a ordem dos motivos (protegido, fora da lista, nao_consegui)', () => {
  const naoConsegui = JSON.stringify({ status: 'nao_consegui', resumo: 'faltou contexto' });

  it('fora da lista sem protegido: o motivo do fora, com o resumo do Claude junto', () => {
    assert.equal(motivoDaConferencia({ branch: 'esteira/1-a', fora: ['src/a.js'], saidaTexto: '' }),
      'a branch esteira/1-a mexeu fora dos caminhos editáveis do config: src/a.js');
    assert.equal(motivoDaConferencia({ branch: 'esteira/1-a', fora: ['src/a.js'], saidaTexto: naoConsegui }),
      'a branch esteira/1-a mexeu fora dos caminhos editáveis do config: src/a.js; o Claude não conseguiu terminar a obra: faltou contexto');
  });

  it('protegido vence o fora; fora vence o nao_consegui; sem nada, o nao_consegui', () => {
    assert.match(motivoDaConferencia({ branch: 'esteira/1-a', proibidos: ['.github/x'], fora: ['src/a.js'], saidaTexto: '' }),
      /^a branch esteira\/1-a mexeu em caminho protegido: \.github\/x$/);
    assert.match(motivoDaConferencia({ branch: 'esteira/1-a', fora: ['src/a.js'], saidaTexto: naoConsegui }), /^a branch .* fora dos/);
    assert.equal(motivoDaConferencia({ branch: 'esteira/1-a', fora: [], saidaTexto: naoConsegui }), 'o Claude não conseguiu terminar a obra: faltou contexto');
  });

  it('fora com mais de 3 nomes: os 3 primeiros e quantos mais; nunca passa de 300', () => {
    assert.equal(motivoDaConferencia({ branch: 'b', fora: ['a', 'b', 'c', 'd', 'e'], saidaTexto: '' }),
      'a branch b mexeu fora dos caminhos editáveis do config: a, b, c (+2)');
    const longo = motivoDaConferencia({ branch: 'b', fora: ['x'.repeat(400)], saidaTexto: naoConsegui });
    assert.ok(Array.from(longo).length <= 300);
    assert.doesNotMatch(longo, /faltou contexto/);
  });
});

describe('caminhos pelo CLI de verdade: a lista branca só da rodada (<desde>)', () => {
  // esteira/5-r: um ajuste à mão fora da lista (manual/), depois a rodada da esteira (D = o topo conferido antes dela).
  let raiz;
  let repo;
  const sha = {};

  before(() => {
    raiz = mkdtempSync(join(tmpdir(), 'esteira-desde-'));
    const remoto = join(raiz, 'remoto.git');
    repo = join(raiz, 'repo');
    execFileSync('git', ['init', '--quiet', '--bare', remoto]);
    execFileSync('git', ['init', '--quiet', '--initial-branch=trunk', repo]);
    const git = (args) => execFileSync('git', [...IDENTIDADE, ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const escrever = (nomes) => {
      for (const nome of nomes) {
        mkdirSync(dirname(join(repo, nome)), { recursive: true });
        writeFileSync(join(repo, nome), `${nome}\n`);
      }
    };
    const commitar = (mensagem) => {
      git(['add', '-A']);
      git(['commit', '--quiet', '-m', mensagem]);
      return git(['rev-parse', 'HEAD']);
    };
    escrever(['README.md', 'outra/velho.txt', 'lib/mover.js']);
    commitar('base');
    git(['checkout', '--quiet', '-b', 'esteira/5-r']);
    escrever(['lib/a.js', 'manual/fora.txt']);
    sha.D = commitar('ajuste à mão');
    // Rodada que só mexe na lista.
    git(['checkout', '--quiet', '-b', 'esteira/6-ok', sha.D]);
    escrever(['lib/b.js']);
    commitar('rodada ok');
    // Rodada que apaga um arquivo fora da lista.
    git(['checkout', '--quiet', '-b', 'esteira/7-apaga', sha.D]);
    git(['rm', '--quiet', 'outra/velho.txt']);
    commitar('apaga');
    // Rodada que renomeia de dentro para fora da lista.
    git(['checkout', '--quiet', '-b', 'esteira/8-move', sha.D]);
    mkdirSync(join(repo, 'src'));
    git(['mv', 'lib/mover.js', 'src/mover.js']);
    commitar('move');
    // Rodada que renomeia de fora para dentro da lista.
    git(['checkout', '--quiet', '-b', 'esteira/11-traz', sha.D]);
    git(['mv', 'outra/velho.txt', 'lib/velho.txt']);
    commitar('traz');
    // Rodada com maiúscula trocada.
    git(['checkout', '--quiet', '-b', 'esteira/9-caixa', sha.D]);
    // Pelo índice, sem passar pelo disco: num disco que não diferencia maiúsculas (o do macOS), Lib/ cairia em lib/.
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: 'Lib/c.js\n', encoding: 'utf8' }).trim();
    git(['-c', 'core.ignorecase=false', 'update-index', '--add', '--cacheinfo', `100644,${blob},Lib/c.js`]);
    git(['commit', '--quiet', '-m', 'caixa']);
    // Um protegido antes de <desde>: vale o PR inteiro.
    git(['checkout', '--quiet', '-b', 'esteira/10-prot', 'trunk']);
    escrever(['.github/workflows/x.yml']);
    sha.P = commitar('protegido');
    escrever(['lib/d.js']);
    commitar('rodada');
    // Um commit que não é da história da 5-r.
    git(['checkout', '--quiet', '-b', 'lado', 'trunk']);
    escrever(['lib/lado.js']);
    sha.L = commitar('lado');
    git(['checkout', '--quiet', 'trunk']);
    git(['remote', 'add', 'origin', remoto]);
    git(['push', '--quiet', 'origin', 'trunk', 'esteira/5-r', 'esteira/6-ok', 'esteira/7-apaga', 'esteira/8-move', 'esteira/9-caixa',
      'esteira/10-prot', 'esteira/11-traz', 'lado']);
  });
  after(() => { rmSync(raiz, { recursive: true, force: true }); });

  const rodar = (args) => rodarCaminhos(['trunk', ...args], { cwd: repo, pasta: raiz });

  it('sem <desde> (implementar), o ajuste à mão fora da lista conta; com <desde>, a rodada que só mexe na lista segue', () => {
    const sem = rodar(['esteira/6-ok']);
    assert.equal(sem.status, 1, sem.stderr);
    assert.equal(sem.saidas.fora, 'manual/fora.txt');
    const com = rodar(['esteira/6-ok', sha.D]);
    assert.equal(com.status, 0, com.stderr);
    assert.equal(com.saidas.fora, '');
    assert.equal(com.saidas.proibidos, '');
    assert.ok(com.stdout.includes('3 arquivo(s) alterado(s) em esteira/6-ok (1 nesta rodada); nenhum caminho protegido nem fora da lista'),
      com.stdout);
  });

  it('a rodada sem mudança nenhuma: segue', () => {
    const r = rodar(['esteira/5-r', sha.D]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes('(0 nesta rodada)'), r.stdout);
  });

  it('apagar fora da lista conta; renomear conta pelo nome que fica fora (o novo ou o antigo); maiúscula trocada conta', () => {
    const casos = [['esteira/7-apaga', 'outra/velho.txt'], ['esteira/8-move', 'src/mover.js'], ['esteira/11-traz', 'outra/velho.txt'],
      ['esteira/9-caixa', 'Lib/c.js']];
    for (const [branch, fora] of casos) {
      const r = rodar([branch, sha.D]);
      assert.equal(r.status, 1, `${branch}: ${r.stderr}`);
      assert.equal(r.saidas.fora, fora, branch);
      assert.equal(r.saidas.motivo, `a branch ${branch} mexeu fora dos caminhos editáveis do config: ${fora}`, branch);
    }
  });

  it('protegido de antes de <desde> ainda barra: os protegidos valem para o PR inteiro', () => {
    const r = rodar(['esteira/10-prot', sha.P]);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.saidas.proibidos, '.github/workflows/x.yml');
    assert.equal(r.saidas.fora, '');
    assert.equal(r.saidas.motivo, 'a branch esteira/10-prot mexeu em caminho protegido: .github/workflows/x.yml');
  });

  it('<desde> fora da história da branch, ou que nem existe aqui: falha fechado, sem as listas', () => {
    for (const desde of [sha.L, 'e'.repeat(40)]) {
      const r = rodar(['esteira/6-ok', desde]);
      assert.equal(r.status, 1, r.stderr);
      assert.equal(r.saidas.motivo, motivoDoDesde('esteira/6-ok', desde));
      assert.equal(r.saidas.proibidos, undefined);
      assert.equal(r.saidas.fora, undefined);
    }
  });
});
