// Invariantes do repositório do núcleo: actions fixadas, permissões declaradas, nada de `uses: ./` fora da CI,
// nenhum ${{ dentro de run:, os arquivos de base (VERSAO, CODEOWNERS, LICENSE, .gitattributes) e todo script
// importável.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { montarSettings } from '../montar-args.mjs';
import {
  RAIZ, acoes, chaveDoJob, corposRun, donoDoNucleo, existe, jobs, ler, passos, usos, valorNoPasso, workflows,
} from './yaml-texto.mjs';

const ARQUIVOS_YAML = [...workflows(), ...acoes()];

describe('actions de terceiros fixadas', () => {
  it('toda action externa usa o SHA de 40 do commit, com a versão em comentário; imagem Docker usa o digest', () => {
    for (const arquivo of ARQUIVOS_YAML) {
      for (const { alvo, resto, numero } of usos(ler(arquivo))) {
        const onde = `${arquivo}:${numero} (${alvo})`;
        if (alvo.startsWith('./') || alvo.startsWith('$/')) continue;
        if (alvo.startsWith('docker://')) {
          assert.match(alvo, /@sha256:[0-9a-f]{64}$/, onde);
          continue;
        }
        assert.match(alvo, /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._/-]+)?@[0-9a-f]{40}$/, onde);
        assert.match(resto, /^\s+#\s*v\d+(\.\d+){0,2}\b/, `${onde}: falta a versão em comentário (# vX.Y.Z)`);
      }
    }
  });

  it('cada action externa tem um pin só em todo o núcleo (o Dependabot troca todos juntos)', () => {
    const pins = new Map();
    for (const arquivo of ARQUIVOS_YAML) {
      for (const { alvo, resto, numero } of usos(ler(arquivo))) {
        if (alvo.startsWith('./') || alvo.startsWith('$/') || alvo.startsWith('docker://')) continue;
        const nome = alvo.replace(/@.*/s, '');
        const pin = `${alvo} ${(/#\s*(v\S+)/.exec(resto) ?? [])[1] ?? ''}`;
        if (!pins.has(nome)) pins.set(nome, new Map());
        pins.get(nome).set(pin, `${arquivo}:${numero}`);
      }
    }
    assert.ok(pins.has('actions/create-github-app-token'), 'o teste não achou o action do token');
    for (const [nome, vistos] of pins) {
      assert.equal(vistos.size, 1, `${nome} com pins diferentes: ${[...vistos].map(([p, o]) => `${o} → ${p}`).join('; ')}`);
    }
  });
});

describe('actions do próprio núcleo', () => {
  it('$/ só aponta para uma pasta que existe em acoes/, e só nos workflows', () => {
    for (const arquivo of ARQUIVOS_YAML) {
      for (const { alvo, numero } of usos(ler(arquivo))) {
        if (!alvo.startsWith('$/')) continue;
        assert.ok(arquivo.startsWith('.github/workflows/'), `${arquivo}:${numero}: $/ dentro de uma action composta`);
        const m = /^\$\/acoes\/([a-z-]+)$/.exec(alvo);
        assert.ok(m, `${arquivo}:${numero}: $/ fora de acoes/ (${alvo})`);
        assert.ok(existe(`acoes/${m[1]}/action.yml`), `${arquivo}:${numero}: ${alvo} não existe`);
      }
    }
  });

  it('nenhum `uses: ./` fora do job isolamento da CI (num reutilizável, ./ é o workspace do repositório alvo)', () => {
    for (const arquivo of ARQUIVOS_YAML) {
      for (const { alvo, numero } of usos(ler(arquivo))) {
        if (!alvo.startsWith('./')) continue;
        assert.equal(arquivo, '.github/workflows/ci.yml', `${arquivo}:${numero}: uses: ${alvo}`);
        assert.equal(alvo, './acoes/isolamento', `${arquivo}:${numero}: uses: ${alvo}`);
      }
    }
  });
});

describe('expressões fora do run:', () => {
  it('nenhum ${{ dentro de run: (tudo entra por env:, para texto de fora nunca virar comando)', () => {
    for (const arquivo of ARQUIVOS_YAML) {
      for (const { corpo, numero } of corposRun(ler(arquivo))) {
        assert.ok(!corpo.includes('${{'), `${arquivo}:${numero}: \${{ dentro de run:`);
      }
    }
  });
});

describe('permissões', () => {
  for (const arquivo of workflows()) {
    it(`${arquivo}: topo com permissions: {} e todo job com permissions próprias`, () => {
      const texto = ler(arquivo);
      assert.match(texto, /^permissions: \{\}\s*$/m, 'o topo precisa de permissions: {}');
      const lista = jobs(texto);
      assert.ok(lista.size > 0, 'nenhum job encontrado');
      for (const [nome, linhas] of lista) {
        assert.ok(chaveDoJob(linhas, 'permissions'), `job ${nome} sem permissions (num reutilizável, herdaria o teto inteiro)`);
      }
    });
  }
});

describe('CI do núcleo', () => {
  const ci = ler('.github/workflows/ci.yml');
  const lista = jobs(ci);

  it('os três checks exigidos pelo ruleset existem com o mesmo nome', () => {
    assert.deepEqual([...lista.keys()].sort(), ['actionlint', 'isolamento', 'testes']);
  });

  it('nenhum job da CI escreve no GitHub', () => {
    for (const [nome, linhas] of lista) {
      const permissoes = chaveDoJob(linhas, 'permissions').join('\n');
      assert.doesNotMatch(permissoes, /write/, `job ${nome}`);
    }
  });

  it('o job isolamento usa a action com bwrap obrigatório e falha se não ficar pronto', () => {
    const lista2 = passos(lista.get('isolamento'));
    const usa = lista2.find((p) => valorNoPasso(p, 'uses') === './acoes/isolamento');
    assert.ok(usa, 'passo com ./acoes/isolamento não encontrado');
    assert.ok(usa.some((l) => /^\s+bwrap: obrigatorio\s*$/.test(l)), 'bwrap: obrigatorio');
    assert.ok(usa.some((l) => /^\s+gancho: nao\s*$/.test(l)), 'gancho: nao');
    assert.ok(!usa.some((l) => /continue-on-error/.test(l)), 'isolamento não pode ser opcional');
    const confere = lista2[lista2.indexOf(usa) + 1]?.join('\n') ?? '';
    assert.match(confere, /PRONTO: \$\{\{ steps\.isolamento\.outputs\.pronto \}\}/);
    assert.match(confere, /exit 1/);
  });

  it('todo checkout sem credencial persistida', () => {
    for (const arquivo of ARQUIVOS_YAML) {
      for (const [nome, linhas] of jobs(ler(arquivo))) {
        for (const passo of passos(linhas)) {
          if (!/^actions\/checkout@/.test(valorNoPasso(passo, 'uses') ?? '')) continue;
          assert.ok(passo.some((l) => /^\s+persist-credentials: false\s*$/.test(l)), `${arquivo}, job ${nome}`);
        }
      }
    }
  });
});

describe('acoes/isolamento', () => {
  const texto = ler('acoes/isolamento/action.yml');
  const [corpo] = corposRun(texto).map((r) => r.corpo);

  it('prova o bubblewrap e nunca falha o passo (devolve pronto e motivo)', () => {
    assert.match(corpo, /bwrap --ro-bind \/ \/ --unshare-pid true/);
    assert.match(corpo, /echo "pronto=false" >> "\$GITHUB_OUTPUT"/);
    assert.match(corpo, /echo "pronto=true" >> "\$GITHUB_OUTPUT"/);
    assert.doesNotMatch(corpo, /^\s*exit 1\b/m, 'a action não derruba o passo: quem chama decide');
  });

  /** A lista do for do exclude, nome a nome (aceita a quebra de linha com barra invertida). */
  function ancorasDoExclude() {
    const m = /for ancora in ((?:[^;\\]|\\\n)+); do/.exec(corpo);
    assert.ok(m, 'o for das âncoras');
    return m[1].replace(/\\\n/g, ' ').trim().split(/\s+/);
  }

  it('as âncoras do isolamento e a pasta de contexto vão para o exclude, só as que não existem no checkout', () => {
    const ancoras = ancorasDoExclude();
    for (const ancora of ['/.bash_profile', '/.bashrc', '/.gitconfig', '/.idea', '/.mcp.json', '/.profile', '/.ripgreprc',
      '/.vscode', '/.zprofile', '/.zshrc', '/scripts']) {
      assert.ok(ancoras.includes(ancora), ancora);
    }
    assert.match(corpo, /\[ ! -e "\.\$ancora" \]/);
    assert.match(corpo, /printf '%s\\n' \/\.esteira\/saida\/ >> \.git\/info\/exclude/);
  });

  it('cada negação de escrita do --settings tem a âncora no exclude (sem o arquivo, vira máscara vazia)', () => {
    const ancoras = ancorasDoExclude();
    const regras = montarSettings('/home/runner/work/_temp').permissions.deny.filter((r) => r.startsWith('Edit('));
    assert.ok(regras.length >= 5, 'as instruções da raiz e o .esteira');
    for (const regra of regras) {
      const m = /^Edit\(\.\/([^/*?)]+)(?:\/\*\*)?\)$/.exec(regra);
      assert.ok(m, `${regra}: só um nome da raiz, com /** no fim se for pasta`);
      assert.ok(ancoras.includes(`/${m[1]}`), `${regra}: falta /${m[1]} no exclude do acoes/isolamento`);
    }
  });

  it('o gancho vem do núcleo e vai para $RUNNER_TEMP/esteira-gancho, nunca do workspace', () => {
    assert.match(corpo, /origem="\$\{NUCLEO:-\}\/scripts"/);
    assert.match(corpo, /destino="\$RUNNER_TEMP\/esteira-gancho"/);
    assert.match(corpo, /chmod 700 "\$destino"/);
  });

  it('o bloco do gancho, no bash: copia o enviar-obra.mjs e o segredos.mjs; sem um deles, falha e não copia nada', () => {
    const bloco = /^( *)if \[ "\$GANCHO" = sim \]; then\n[\s\S]*?^\1fi$/m.exec(corpo);
    assert.ok(bloco, 'o bloco do gancho');
    const raiz = mkdtempSync(join(tmpdir(), 'esteira-isolamento-'));
    try {
      const temp = join(raiz, 'temp');
      const rodar = (nucleo) => spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c',
        `set -u\nfalha() { echo "falha: $1"; exit 0; }\n${bloco[0]}\necho copiado`], {
        encoding: 'utf8', env: { PATH: process.env.PATH, GANCHO: 'sim', NUCLEO: nucleo, RUNNER_TEMP: temp },
      });
      let r = rodar(RAIZ);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /^copiado$/m);
      assert.deepEqual(readdirSync(join(temp, 'esteira-gancho')).sort(), ['enviar-obra.mjs', 'segredos.mjs']);
      for (const falta of ['segredos.mjs', 'enviar-obra.mjs']) {
        const nucleo = join(raiz, `sem-${falta}`);
        mkdirSync(join(nucleo, 'scripts'), { recursive: true });
        for (const nome of ['enviar-obra.mjs', 'segredos.mjs'].filter((x) => x !== falta)) {
          copyFileSync(join(RAIZ, 'scripts', nome), join(nucleo, 'scripts', nome));
        }
        rmSync(temp, { recursive: true, force: true });
        r = rodar(nucleo);
        assert.match(r.stdout, /^falha: o gancho de envio do núcleo não foi achado/m, falta);
        assert.doesNotMatch(r.stdout, /^copiado$/m, falta);
        assert.equal(existsSync(join(temp, 'esteira-gancho')), false, falta);
      }
    } finally {
      rmSync(raiz, { recursive: true, force: true });
    }
  });

  it('o trailer é validado antes de virar hook', () => {
    assert.match(corpo, /grep -qxE '\[A-Z\]\[A-Za-z-\]\{0,40\}: \[a-z0-9-\]\{1,40\}'/);
    assert.match(corpo, /git interpret-trailers --in-place --if-exists doNothing --trailer/);
  });

  it('as entradas chegam por env:', () => {
    for (const nome of ['BWRAP: ${{ inputs.bwrap }}', 'GANCHO: ${{ inputs.gancho }}', 'TRAILER: ${{ inputs.trailer }}']) {
      assert.ok(texto.includes(nome), nome);
    }
  });
});

describe('arquivos de base', () => {
  it('VERSAO no formato vX.Y.Z', () => {
    assert.match(ler('VERSAO'), /^v\d+\.\d+\.\d+\n?$/);
  });

  it('CODEOWNERS com dono para todo arquivo: o dono do LICENSE (o teste não escreve o login)', () => {
    const dono = donoDoNucleo();
    assert.match(dono, /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/);
    assert.ok(ler('.github/CODEOWNERS').split('\n').includes(`* @${dono}`), 'falta a linha "* @<dono do LICENSE>"');
  });

  it('.gitattributes normaliza fim de linha', () => {
    assert.equal(ler('.gitattributes').trim(), '* text=auto eol=lf');
  });

  it('LICENSE MIT', () => {
    assert.match(ler('LICENSE'), /^MIT License\n/);
  });

  it('os erros do actionlint viram anotação (o matcher é registrado antes do passo que roda o actionlint)', () => {
    const matcher = JSON.parse(ler('.github/actionlint-matcher.json'));
    const [padrao] = matcher.problemMatcher[0].pattern;
    const re = new RegExp(padrao.regexp);
    const m = re.exec('.github/workflows/x.yml:12:7: property "y" is not defined in object type {} [expression]');
    assert.ok(m, 'o padrão não reconhece a saída do actionlint');
    assert.deepEqual([m[padrao.file], m[padrao.line], m[padrao.column], m[padrao.code]], ['.github/workflows/x.yml', '12', '7', 'expression']);
    const lista = passos(jobs(ler('.github/workflows/ci.yml')).get('actionlint'));
    const iMatcher = lista.findIndex((p) => p.some((l) => l.includes('::add-matcher::.github/actionlint-matcher.json')));
    const iLint = lista.findIndex((p) => /^docker:\/\/rhysd\/actionlint@/.test(valorNoPasso(p, 'uses') ?? ''));
    assert.ok(iMatcher >= 0 && iLint > iMatcher);
    assert.equal(valorNoPasso(lista[iLint], 'args'), '-no-color');
  });

  it('o actionlint só ignora o $/ das actions do núcleo e o job.workflow_sha', () => {
    const ignores = ler('.github/actionlint.yaml').split('\n').filter((l) => /^\s+- '/.test(l));
    assert.deepEqual(ignores.map((l) => l.trim()), [
      `- 'specifying action "\\$/acoes/[a-z-]+" in invalid format'`,
      `- 'property "workflow_sha" is not defined in object type \\{check_run_id: number; container:'`,
    ]);
  });
});

describe('scripts do núcleo', () => {
  // Um export renomeado só quebra quando o módulo carrega, e os scripts das obras ainda não rodam em workflow.
  it('todo scripts/*.mjs importa sem erro e sem rodar a função principal', async () => {
    const nomes = readdirSync(join(RAIZ, 'scripts')).filter((nome) => nome.endsWith('.mjs')).sort();
    assert.ok(nomes.includes('lib.mjs') && nomes.length >= 10, `scripts achados: ${nomes.join(', ')}`);
    const codigoAntes = process.exitCode;
    for (const nome of nomes) {
      try {
        await import(pathToFileURL(join(RAIZ, 'scripts', nome)).href);
      } catch (erro) {
        assert.fail(`scripts/${nome} não importa: ${erro?.message ?? erro}`);
      }
    }
    await new Promise((resolver) => setImmediate(resolver));
    assert.equal(process.exitCode, codigoAntes, 'algum script rodou a função principal só por ser importado');
  });
});
