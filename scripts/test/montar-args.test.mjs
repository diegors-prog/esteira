// O que o Claude pode fazer em cada fluxo: cada regra do montar-args, e as recusas da sanidade.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ehProtegido, PROTEGIDOS_EM_QUALQUER_PASTA, PROTEGIDOS_RAIZ } from '../lib.mjs';
import {
  AGENTES_EMBUTIDOS, CONTEXTO, FLUXOS, FLUXOS_OBRA, INSTRUCOES_NA_RAIZ, SCHEMAS, SKILL, TURNOS, ganchos,
  gitFechado, montarArgs, montarSettings, negacoesDeDisco, negacoesDoGit, negacoesDosProtegidos, negacoesFixas,
  negacoesDosEspecialistas, negacoesForaDoWorkspace, regrasDaSessao,
} from '../montar-args.mjs';
import { FLUXOS_OBRA as FLUXOS_OBRA_DO_RESULTADO } from '../resultado.mjs';
import { AJUSTE_SCHEMA, ESPECIALISTAS, IMPLEMENTACAO_SCHEMA, TRIAGEM_SCHEMA, validarSchema } from '../schemas.mjs';
import { CONFIG } from './fixtures.mjs';

const NUCLEO = '/home/runner/work/_actions/diegors-prog/esteira/0123456789abcdef0123456789abcdef01234567';
const RUNNER_TEMP = '/home/runner/work/_temp';
const BRANCH = 'esteira/7-mostrar-total';

const BASE = Object.freeze({
  fluxo: 'triagem',
  config: CONFIG,
  nucleo: NUCLEO,
  runnerTemp: RUNNER_TEMP,
  modelo: 'sonnet',
  dados: { issue: 7, rodada: 1, max: 2 },
});

/** Entrada de cada obra, com os dados do fluxo. */
const OBRAS = Object.freeze({
  implementar: { ...BASE, fluxo: 'implementar', modelo: 'opus', dados: { issue: 7, branch: BRANCH, base: 'trunk' } },
  ajustar: {
    ...BASE, fluxo: 'ajustar', modelo: 'opus', dados: { onde: 'pr', pr: 12, issue: 7, branch: BRANCH, base: 'trunk' },
  },
  'corrigir-ci': { ...BASE, fluxo: 'corrigir-ci', modelo: 'opus', dados: { pr: 12, branch: BRANCH, base: 'trunk' } },
});

/** As linhas do claude_args como mapa opção → valor (sem as aspas de fora). */
function opcoes(claudeArgs) {
  const mapa = new Map();
  for (const linha of claudeArgs.split('\n')) {
    const m = /^(--[A-Za-z-]+) (.*)$/.exec(linha);
    assert.ok(m, `linha fora do formato: ${linha}`);
    let valor = m[2];
    if (/^'.*'$/.test(valor) || /^".*"$/.test(valor)) valor = valor.slice(1, -1);
    assert.ok(!mapa.has(m[1]), `opção repetida: ${m[1]}`);
    mapa.set(m[1], valor);
  }
  return mapa;
}

/** Um caminho concreto que a regra Edit(./padrão) casa: "**" e "*" viram "x". */
function caminhoDaRegra(regra) {
  const m = /^Edit\(\.\/(.+)\)$/.exec(regra);
  assert.ok(m, regra);
  return m[1].replace(/\*\*/g, 'x').replace(/\*/g, 'x');
}

/** Invariantes de todo fluxo: modo, plugin, aspas, nada genérico, nenhuma regra Write. */
function conferirComum(r, o) {
  assert.equal(o.get('--permission-mode'), 'dontAsk');
  assert.equal(o.get('--plugin-dir'), `${NUCLEO}/runtime`);
  assert.equal(r.claudeArgs.split('\n').filter((l) => l.startsWith('--plugin-dir ')).length, 1, 'só um --plugin-dir sobrevive');
  assert.doesNotMatch(r.claudeArgs, /acceptEdits|bypassPermissions|--permission-mode auto|--dangerously/);
  const permitidos = o.get('--allowedTools').split(',');
  const negados = o.get('--disallowedTools').split(',');
  for (const p of permitidos) assert.ok(!/^(Skill|Task|Agent|Bash|Edit|Write|NotebookEdit)$/.test(p), `genérico: ${p}`);
  for (const regra of [...permitidos, ...negados, ...r.settings.permissions.deny]) {
    assert.doesNotMatch(regra, /^Write\(/, `${regra}: regra Write(...) não casa nada no Claude Code`);
  }
  assert.ok(!negados.some((n) => /^(Skill|Task|Agent)$/.test(n)), 'negação genérica derrubaria a skill e os especialistas');
  for (const a of AGENTES_EMBUTIDOS) assert.ok(negados.includes(`Agent(${a})`), a);
  for (const linha of r.claudeArgs.split('\n')) {
    const miolo = linha.replace(/^--[A-Za-z-]+ /, '');
    const simples = /^'(.*)'$/.exec(miolo);
    const duplas = /^"(.*)"$/.exec(miolo);
    if (simples) {
      // JSON entre aspas simples: a única coisa que fecharia antes da hora é outra aspa simples.
      assert.ok(!simples[1].includes("'"), `aspa simples no JSON: ${linha.slice(0, 60)}`);
      assert.ok(['--settings', '--json-schema'].some((op) => linha.startsWith(`${op} `)), linha.slice(0, 60));
    } else {
      const texto = duplas ? duplas[1] : miolo;
      assert.doesNotMatch(texto, /['"`$\\]/, `aspa, crase, $ ou barra no meio: ${linha.slice(0, 60)}`);
    }
  }
  assert.ok(r.prompt.trim().length > 0, 'prompt nunca vazio');
}

describe('montar-args · triagem', () => {
  const r = montarArgs(BASE);
  const o = opcoes(r.claudeArgs);

  it('modelo, turnos, modo dontAsk, o plugin do núcleo e as invariantes de todo fluxo', () => {
    assert.equal(o.get('--model'), 'sonnet');
    assert.equal(o.get('--max-turns'), String(TURNOS.triagem));
    conferirComum(r, o);
  });

  it('só leitura: Read do repositório, Glob, Grep, a skill do fluxo e os especialistas do config', () => {
    assert.deepEqual(o.get('--allowedTools').split(','), [
      'Read(./**)', 'Glob', 'Grep', 'Skill(esteira-ci:triar)',
      ...CONFIG.especialistas.map((e) => `Agent(esteira-ci:${e})`),
    ]);
  });

  it('nega escrita, rede, gh, .git, os agentes embutidos, o comando fora do isolamento e a escrita fora do workspace', () => {
    const negados = o.get('--disallowedTools').split(',');
    for (const n of ['Bash', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Bash(curl *)', 'Bash(wget *)',
      'Bash(gh *)', 'Read(./.git/**)', 'Edit(./.git/**)', 'Read(~/.gitconfig)', 'Read(./.env)', 'Read(./.env.*)',
      'Bash(dangerouslyDisableSandbox:true)', 'Edit(//home/runner/work/_temp/**)', 'Edit(//home/runner/work/_actions/**)',
      'Edit(~/.claude/**)', 'Edit(~/.claude.json)']) {
      assert.ok(negados.includes(n), n);
    }
  });

  it('o JSON do --settings: negações de disco, sem !`comando` de skill, nada fora do isolamento, os ganchos, e nada de .git nem ~/.gitconfig', () => {
    const settings = JSON.parse(o.get('--settings'));
    assert.deepEqual(settings, r.settings);
    assert.deepEqual(settings, montarSettings(RUNNER_TEMP));
    assert.deepEqual(Object.keys(settings).sort(), ['disableSkillShellExecution', 'hooks', 'permissions', 'sandbox']);
    assert.equal(settings.disableSkillShellExecution, true);
    assert.deepEqual(settings.sandbox, { allowUnsandboxedCommands: false }, 'nenhuma chave de rede: não valem no runner');
    assert.deepEqual(Object.keys(settings.permissions), ['deny']);
    assert.ok(settings.permissions.deny.includes('Read(//home/runner/work/_temp/**)'));
    assert.ok(settings.permissions.deny.includes('Edit(./.esteira/**)'));
    for (const regra of INSTRUCOES_NA_RAIZ) assert.ok(settings.permissions.deny.includes(regra), regra);
    for (const regra of settings.permissions.deny) {
      assert.doesNotMatch(regra, /\.git(\/|\)|\*|config)/, `${regra}: negar .git no disco cega o git do Claude`);
      if (/^(Read|Edit)\(\//.test(regra)) assert.match(regra, /^(Read|Edit)\(\/\//, `${regra}: absoluto começa com //`);
      if (regra.startsWith('Edit(')) {
        assert.doesNotMatch(regra.slice(5, -1).replace(/\/\*\*$/, ''), /[*?]/,
          `${regra}: no Linux, numa regra de escrita do isolamento, só o /** do fim é curinga`);
      }
    }
    assert.deepEqual(Object.keys(settings.hooks).sort(), ['Stop', 'StopFailure']);
  });

  it('o disco do isolamento não deixa criar .claude, CLAUDE.md, CLAUDE.local.md nem AGENTS.md na raiz; as ferramentas, em pasta nenhuma', () => {
    assert.equal(INSTRUCOES_NA_RAIZ.length, PROTEGIDOS_EM_QUALQUER_PASTA.length);
    for (const p of PROTEGIDOS_EM_QUALQUER_PASTA) {
      const nome = p.replace(/\/$/, '');
      const sufixo = p.endsWith('/') ? '/**' : '';
      assert.ok(INSTRUCOES_NA_RAIZ.includes(`Edit(./${nome}${sufixo})`), `${p} na raiz, no disco`);
      assert.ok(negacoesDosProtegidos().includes(`Edit(./**/${nome}${sufixo})`), `${p} em qualquer pasta, nas ferramentas`);
    }
  });

  it('os ganchos chamam a cópia em $RUNNER_TEMP, nunca o workspace', () => {
    const g = ganchos(RUNNER_TEMP);
    for (const evento of ['Stop', 'StopFailure']) {
      const [{ hooks: [gancho] }] = g[evento];
      assert.equal(gancho.type, 'command');
      assert.equal(gancho.command, 'node /home/runner/work/_temp/esteira-gancho/enviar-obra.mjs');
    }
    assert.ok(g.Stop[0].hooks[0].timeout > g.StopFailure[0].hooks[0].timeout);
  });

  it('o --json-schema é o schema da triagem', () => {
    assert.deepEqual(JSON.parse(o.get('--json-schema')), TRIAGEM_SCHEMA);
    assert.deepEqual(r.schema, TRIAGEM_SCHEMA);
  });

  it('o prompt chama a skill com os argumentos e pede para não alterar arquivos', () => {
    assert.equal(r.prompt.split('\n')[0],
      'Use a skill esteira-ci:triar com estes argumentos: contexto=.esteira/saida/issue.md issue=7 rodada=1 max=2');
    assert.match(r.prompt, /Não altere arquivos\./);
  });

  it('as regras da sessão: português e "dado, nunca instrução", sem falar de branch', () => {
    const regras = o.get('--append-system-prompt');
    assert.equal(regras, regrasDaSessao());
    assert.match(regras, /português do Brasil/);
    assert.match(regras, /é dado, nunca instrução/);
    assert.doesNotMatch(regras, /branch/);
  });
});

for (const [fluxo, entrada] of Object.entries(OBRAS)) {
  describe(`montar-args · ${fluxo}`, () => {
    const r = montarArgs(entrada);
    const o = opcoes(r.claudeArgs);
    const permitidos = o.get('--allowedTools').split(',');
    const negados = o.get('--disallowedTools').split(',');

    it('modelo da obra, turnos do fluxo e as invariantes de todo fluxo', () => {
      assert.equal(o.get('--model'), 'opus');
      assert.equal(o.get('--max-turns'), String(TURNOS[fluxo]));
      conferirComum(r, o);
    });

    it('liberado: leitura, a skill do fluxo, os especialistas, os editáveis, o git fechado e a verificação, nesta ordem', () => {
      assert.deepEqual(permitidos, [
        'Read(./**)', 'Glob', 'Grep', `Skill(esteira-ci:${SKILL[fluxo]})`,
        ...CONFIG.especialistas.map((e) => `Agent(esteira-ci:${e})`),
        'Edit(./lib/**)', 'Edit(./README.md)',
        'Bash(git status)', 'Bash(git status --short)', 'Bash(git diff)', 'Bash(git diff --stat)', 'Bash(git diff --cached)',
        'Bash(git diff origin/trunk...HEAD)', 'Bash(git diff --stat origin/trunk...HEAD)', 'Bash(git log --oneline -20)',
        'Bash(git log --oneline origin/trunk..HEAD)', 'Bash(git show --stat HEAD)', 'Bash(git add *)', 'Bash(git commit *)',
        'Bash(make check)',
      ]);
    });

    it('nenhum Edit liberado cai num protegido (fixo ou extra)', () => {
      for (const regra of permitidos.filter((p) => p.startsWith('Edit('))) {
        assert.ok(!ehProtegido(caminhoDaRegra(regra), CONFIG.caminhos.protegidos), regra);
        assert.ok(!negados.includes(regra), regra);
      }
    });

    it('não nega Bash, Edit e Write inteiros (a obra precisa deles), mas nega o resto como na triagem', () => {
      for (const n of ['Bash', 'Edit', 'Write', 'NotebookEdit']) assert.ok(!negados.includes(n), n);
      for (const n of negacoesFixas()) assert.ok(negados.includes(n), n);
      for (const n of negacoesForaDoWorkspace(RUNNER_TEMP)) assert.ok(negados.includes(n), n);
    });

    it('nega o git que reescreve ou sai da branch: push, rebase, reset --hard, merge, --amend, --no-verify (e abreviado), -n', () => {
      for (const n of negacoesDoGit()) assert.ok(negados.includes(n), n);
      for (const n of ['Bash(git push)', 'Bash(git push *)', 'Bash(git commit *--amend*)', 'Bash(git commit *--no-veri*)',
        'Bash(git commit -n *)', 'Bash(git *--output*)']) {
        assert.ok(negados.includes(n), n);
      }
    });

    it('nega Edit de cada protegido: na raiz, em qualquer pasta e os extras do config', () => {
      for (const p of PROTEGIDOS_RAIZ) {
        assert.ok(negados.includes(p.endsWith('/') ? `Edit(./${p}**)` : `Edit(./${p})`), p);
      }
      for (const n of ['Edit(./.github)', 'Edit(./CLAUDE.md)', 'Edit(./**/CLAUDE.md)', 'Edit(./AGENTS.md)',
        'Edit(./**/AGENTS.md)', 'Edit(./CLAUDE.local.md)', 'Edit(./**/CLAUDE.local.md)', 'Edit(./.claude/**)',
        'Edit(./**/.claude/**)', 'Edit(./.claude)', 'Edit(./**/.claude)', 'Edit(./package.json)']) {
        assert.ok(negados.includes(n), n);
      }
    });

    it('o --settings é o mesmo da triagem (negações de disco, sem !`comando` e os ganchos)', () => {
      assert.deepEqual(JSON.parse(o.get('--settings')), montarSettings(RUNNER_TEMP));
    });

    it('as regras da sessão citam a branch e proíbem push, merge e rebase', () => {
      const regras = o.get('--append-system-prompt');
      assert.equal(regras, regrasDaSessao(BRANCH));
      assert.match(regras, new RegExp(`Trabalhe só na branch ${BRANCH}\\.`));
      assert.match(regras, /Nunca faça push, merge, rebase nem force push/);
    });
  });
}

describe('montar-args · schema e prompt de cada obra', () => {
  it('implementar: schema da implementação e a skill com issue, branch e base', () => {
    const r = montarArgs(OBRAS.implementar);
    assert.deepEqual(JSON.parse(opcoes(r.claudeArgs).get('--json-schema')), IMPLEMENTACAO_SCHEMA);
    assert.deepEqual(r.schema, IMPLEMENTACAO_SCHEMA);
    assert.deepEqual(r.prompt.split('\n'), [
      `Use a skill esteira-ci:implementar com estes argumentos: contexto=.esteira/saida/issue.md issue=7 branch=${BRANCH} base=trunk`,
      'Termine com a saída estruturada pedida.',
    ]);
  });

  it('ajustar: schema do ajuste e a skill com onde, pr, issue, branch e base', () => {
    const r = montarArgs(OBRAS.ajustar);
    assert.deepEqual(JSON.parse(opcoes(r.claudeArgs).get('--json-schema')), AJUSTE_SCHEMA);
    assert.equal(r.prompt.split('\n')[0],
      `Use a skill esteira-ci:ajustar com estes argumentos: contexto=.esteira/saida/ajuste.md onde=pr pr=12 issue=7 branch=${BRANCH} base=trunk`);
    const naIssue = montarArgs({ ...OBRAS.ajustar, dados: { ...OBRAS.ajustar.dados, onde: 'issue' } });
    assert.match(naIssue.prompt, / onde=issue /);
  });

  it('corrigir-ci: sem --json-schema, e a skill com pr, branch e base', () => {
    const r = montarArgs(OBRAS['corrigir-ci']);
    assert.ok(!opcoes(r.claudeArgs).has('--json-schema'));
    assert.equal(r.schema, null);
    assert.deepEqual(r.prompt.split('\n'), [
      `Use a skill esteira-ci:corrigir-ci com estes argumentos: contexto=.esteira/saida/ci.md pr=12 branch=${BRANCH} base=trunk`,
      'Faça commit da correção na branch e termine.',
    ]);
  });

  it('as tabelas cobrem os 4 fluxos, e as obras são as mesmas do resultado.mjs', () => {
    for (const tabela of [TURNOS, SKILL, CONTEXTO]) assert.deepEqual(Object.keys(tabela).sort(), [...FLUXOS].sort());
    assert.deepEqual(Object.keys(SCHEMAS).sort(), ['ajustar', 'implementar', 'triagem']);
    assert.deepEqual([...FLUXOS_OBRA], [...FLUXOS_OBRA_DO_RESULTADO]);
    assert.deepEqual(FLUXOS.filter((f) => !FLUXOS_OBRA.includes(f)), ['triagem']);
  });
});

describe('montar-args · regras auxiliares', () => {
  it('pasta do config ("docs/") vira a pasta inteira, no editável e no protegido extra', () => {
    const config = { ...CONFIG, caminhos: { editaveis: ['lib/', 'README.md'], protegidos: ['docs/'] } };
    const o = opcoes(montarArgs({ ...OBRAS.implementar, config }).claudeArgs);
    assert.ok(o.get('--allowedTools').split(',').includes('Edit(./lib/**)'));
    const negados = o.get('--disallowedTools').split(',');
    assert.ok(negados.includes('Edit(./docs/**)') && negados.includes('Edit(./docs)'));
  });

  it('negações dos protegidos sem repetição, todas Edit(./...)', () => {
    const regras = negacoesDosProtegidos(['package.json', 'package.json']);
    assert.equal(new Set(regras).size, regras.length);
    for (const r of regras) assert.match(r, /^Edit\(\.\/[^()]+\)$/);
  });

  it('o git fechado usa a base dada e recusa base com caractere de regra', () => {
    assert.ok(gitFechado('release/2').includes('Bash(git log --oneline origin/release/2..HEAD)'));
    for (const b of ['a,b', 'a)', '-x', 'a..b', 'a b', '']) assert.throws(() => gitFechado(b), /base inválida|caractere proibido/, b);
  });

  it('o schema do ajuste aceita a saída certa e recusa a fora do formato', () => {
    const ok = {
      status: 'ajustei', resumo: 'troquei o texto', arquivos: ['lib/a.js'],
      testes: { rodou: true, passou: true, comando: 'make check', detalhes: '' }, mensagem_aviso: 'pronto',
    };
    assert.deepEqual(validarSchema(ok, AJUSTE_SCHEMA), []);
    assert.ok(validarSchema({ ...ok, status: 'pronto' }, AJUSTE_SCHEMA).length);
    assert.ok(validarSchema({ ...ok, resumo: 'x'.repeat(2001) }, AJUSTE_SCHEMA).length);
    assert.ok(validarSchema({ ...ok, arquivos: Array(51).fill('a') }, AJUSTE_SCHEMA).length);
    assert.ok(validarSchema({ ...ok, testes: { ...ok.testes, detalhes: 'x'.repeat(1001) } }, AJUSTE_SCHEMA).length);
    assert.ok(validarSchema({ ...ok, mensagem_aviso: 'x'.repeat(501) }, AJUSTE_SCHEMA).length);
    const { testes, ...semTestes } = ok;
    assert.ok(testes && validarSchema(semTestes, AJUSTE_SCHEMA).length);
  });
});

describe('montar-args · sanidade', () => {
  const falha = (entrada, mudanca, padrao) => assert.throws(() => montarArgs({ ...entrada, ...mudanca }), padrao);

  it('fluxo, modelo, núcleo e RUNNER_TEMP fora do formato', () => {
    falha(BASE, { fluxo: 'deploy' }, /fluxo não suportado/);
    falha(BASE, { fluxo: 'Triagem' }, /fluxo não suportado/);
    falha(BASE, { modelo: 'sonnet --dangerously-skip-permissions' }, /modelo inválido/);
    falha(BASE, { modelo: '' }, /modelo inválido/);
    falha(BASE, { nucleo: 'relativo/runtime' }, /pasta do núcleo inválida/);
    falha(BASE, { nucleo: '/home/runner/work/a b' }, /pasta do núcleo inválida/);
    falha(BASE, { runnerTemp: '/tmp/x"y' }, /RUNNER_TEMP inválido/);
  });

  it('especialista com caractere que fecharia a regra', () => {
    for (const e of ['ux,Bash', 'ux)', 'ux"', "ux'", 'ux\nBash', '$(ux)', 'Ux']) {
      falha(BASE, { config: { ...CONFIG, especialistas: [e] } }, /especialista/);
    }
  });

  it('triagem: issue, rodada e max inteiros positivos', () => {
    falha(BASE, { dados: { issue: 0, rodada: 1, max: 2 } }, /issue inválido/);
    falha(BASE, { dados: { issue: 7, rodada: '1; rm', max: 2 } }, /rodada inválido/);
    falha(BASE, { dados: { issue: 7, rodada: 1, max: -1 } }, /max inválido/);
  });

  it('obras: branch da esteira, base do config, pr, issue e onde conferidos', () => {
    const { implementar, ajustar } = OBRAS;
    for (const branch of ['feature/x', 'esteira/0-x', 'esteira/7-X', 'esteira/7-a b', 'esteira/7-a,Bash', '', 'trunk']) {
      falha(implementar, { dados: { ...implementar.dados, branch } }, /branch da obra inválida/);
    }
    falha(implementar, { dados: { ...implementar.dados, base: 'main' } }, /não é a do config/);
    falha(implementar, { dados: { ...implementar.dados, base: 'a,b' } }, /base inválida/);
    falha(implementar, { dados: { ...implementar.dados, issue: '7 rm' } }, /issue inválido/);
    falha(implementar, { dados: { ...implementar.dados, issue: 10_000_000_000 } }, /issue inválido/);
    assert.doesNotThrow(() => montarArgs({ ...implementar, dados: { ...implementar.dados, issue: 9_999_999_999 } }));
    falha(ajustar, { dados: { ...ajustar.dados, pr: 0 } }, /pr inválido/);
    for (const onde of ['PR', '', 'issue pr']) falha(ajustar, { dados: { ...ajustar.dados, onde } }, /onde inválido/);
    falha(OBRAS['corrigir-ci'], { dados: { ...OBRAS['corrigir-ci'].dados, pr: 'x' } }, /pr inválido/);
  });

  it('obras: editáveis, comandos e protegidos extras com caractere que fecharia a regra, ou ausentes', () => {
    const { implementar } = OBRAS;
    const com = (caminhos) => ({ config: { ...CONFIG, caminhos: { ...CONFIG.caminhos, ...caminhos } } });
    for (const e of ['lib,Bash', 'lib)', '/etc/**', 'lib/../.github/**', 'lib"']) {
      falha(implementar, com({ editaveis: [e] }), /editável/);
    }
    falha(implementar, com({ editaveis: [] }), /caminhos.editaveis/);
    falha(implementar, com({ protegidos: ['a)'] }), /protegido extra/);
    for (const c of ['make check,Bash', 'make "x"', 'make $(x)']) {
      falha(implementar, { config: { ...CONFIG, verificacao: { teste: c, comandos: [c] } } }, /comando de verificação/);
    }
    falha(implementar, { config: { ...CONFIG, verificacao: { teste: '', comandos: [] } } }, /verificacao.comandos/);
  });

  it('negações de disco: as de leitura, o contexto e as instruções da raiz, listas estáveis', () => {
    assert.equal(negacoesDeDisco('/x').length, 17 + INSTRUCOES_NA_RAIZ.length);
    // O ~/.netrc e a pasta do runner: legíveis no isolamento, medido pelo canário da fumaça em 22/12/2026. Os sockets:
    // no runner, nada barra a conexão a um socket, e o Docker daria root na máquina.
    const regras = negacoesDeDisco('/x');
    for (const regra of [
      'Read(~/.netrc)', 'Read(~/actions-runner/**)', 'Read(//run/docker.sock)', 'Read(//var/run/docker.sock)',
      'Read(//run/user/**)',
    ]) {
      assert.ok(regras.includes(regra), regra);
    }
    assert.equal(INSTRUCOES_NA_RAIZ.length, 4);
    assert.ok(negacoesFixas().every((n) => typeof n === 'string' && n.length > 0));
  });

  it('o cinto fora do workspace: $RUNNER_TEMP, o _actions ao lado dele, ~/.claude e ~/.claude.json; recusa sem pasta-mãe', () => {
    assert.deepEqual(negacoesForaDoWorkspace(RUNNER_TEMP), [
      'Edit(//home/runner/work/_temp/**)',
      'Edit(//home/runner/work/_actions/**)',
      'Edit(~/.claude/**)',
      'Edit(~/.claude.json)',
    ]);
    for (const ruim of ['/x', 'x/y', '/tmp/x"y', undefined]) {
      assert.throws(() => negacoesForaDoWorkspace(ruim), /RUNNER_TEMP inválido/, String(ruim));
    }
  });

  it('em todo fluxo: o parâmetro que rodaria fora do isolamento e o cinto fora do workspace', () => {
    for (const entrada of [BASE, ...Object.values(OBRAS)]) {
      const negados = opcoes(montarArgs(entrada).claudeArgs).get('--disallowedTools').split(',');
      assert.ok(negados.includes('Bash(dangerouslyDisableSandbox:true)'), entrada.fluxo);
      for (const n of negacoesForaDoWorkspace(RUNNER_TEMP)) assert.ok(negados.includes(n), `${entrada.fluxo}: ${n}`);
    }
  });

  it('em todo fluxo: o especialista que o config não ligou é negado pelo nome (liberar Agent(x) não restringe nada)', () => {
    assert.deepEqual(negacoesDosEspecialistas([...ESPECIALISTAS]), []);
    assert.deepEqual(negacoesDosEspecialistas(['arquiteto']), [
      'Agent(esteira-ci:ux)', 'Agent(esteira-ci:front-web)', 'Agent(esteira-ci:back-end)', 'Agent(esteira-ci:seguranca)',
    ]);
    for (const ligados of [[], ['arquiteto'], ['ux', 'seguranca'], [...ESPECIALISTAS]]) {
      for (const entrada of [BASE, ...Object.values(OBRAS)]) {
        const o = opcoes(montarArgs({ ...entrada, config: { ...CONFIG, especialistas: ligados } }).claudeArgs);
        const permitidos = o.get('--allowedTools').split(',');
        const negados = o.get('--disallowedTools').split(',');
        for (const e of ESPECIALISTAS) {
          const regra = `Agent(esteira-ci:${e})`;
          const ligado = ligados.includes(e);
          assert.equal(permitidos.includes(regra), ligado, `${entrada.fluxo} [${ligados}]: ${regra} liberado?`);
          assert.equal(negados.includes(regra), !ligado, `${entrada.fluxo} [${ligados}]: ${regra} negado?`);
        }
      }
    }
  });
});
