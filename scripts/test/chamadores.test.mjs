// Os modelos de chamador (modelos/chamadores/): o que vai no repositório alvo. Um job só, o freio primeiro, a fila,
// o teto igual ao que o núcleo pede, o uses com SHA e versão, o contrato e os segredos por nome. A guarda não tem fila
// nem filtro além do freio, passa só os segredos de aviso e leva a base ({{BASE}}) no filtro do push. O corrigir-ci
// leva o nome da CI ({{CI}}, o ci.workflow do config) no filtro do workflow_run.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CONTRATO } from '../autorizar.mjs';
import { FREIO } from '../lib.mjs';
import { RAIZ, chaveDoJob, existe, jobs, ler, paresDoBloco, permissoesDoJob } from './yaml-texto.mjs';
import { segredosDoFluxo } from './constantes.mjs';

const MODELOS = readdirSync(join(RAIZ, 'modelos/chamadores')).filter((n) => /^esteira-[a-z-]+\.yml$/.test(n)).sort();

const FILAS = Object.freeze({
  triagem: 'esteira-conversa', implementar: 'esteira-obra', ajustar: 'esteira-obra', 'corrigir-ci': 'esteira-obra', guarda: null,
});

/** Os marcadores que o instalador preenche: a base só no da guarda (o filtro do push), a CI só no do corrigir-ci. */
const marcadoresDo = (fluxo) => ({ guarda: ['{{BASE}}'], 'corrigir-ci': ['{{CI}}'] }[fluxo] ?? []).concat(['{{SHA}}', '{{VERSAO}}'])
  .sort();

const NIVEL = Object.freeze({ read: 1, write: 2 });

/** O teto que o núcleo precisa: para cada escopo, o maior nível entre os jobs do workflow reutilizável. */
function tetoDoNucleo(nome) {
  const teto = {};
  for (const linhas of jobs(ler(`.github/workflows/${nome}`)).values()) {
    for (const [escopo, nivel] of Object.entries(permissoesDoJob(linhas))) {
      if (!teto[escopo] || NIVEL[nivel] > NIVEL[teto[escopo]]) teto[escopo] = nivel;
    }
  }
  return teto;
}

/** Os segredos declarados no workflow reutilizável. */
function segredosDoNucleo(nome) {
  const texto = ler(`.github/workflows/${nome}`);
  return [...texto.matchAll(/^ {6}([A-Z_]+):\s*$/gm)].map((m) => m[1]).sort();
}

describe('modelos de chamador', () => {
  it('existe ao menos o da triagem', () => {
    assert.ok(MODELOS.includes('esteira-triagem.yml'));
  });

  for (const nome of MODELOS) {
    const texto = ler(`modelos/chamadores/${nome}`);
    const fluxo = nome.replace(/^esteira-|\.yml$/g, '');
    const lista = jobs(texto);

    describe(nome, () => {
      it('tem o workflow do mesmo nome no núcleo', () => {
        assert.ok(existe(`.github/workflows/${nome}`));
      });

      it('cabeçalho sem marcador: de onde veio, sem edição à mão além dos marcadores, a versão é a do uses:', () => {
        // O PR do Dependabot troca só a linha do uses:; um cabeçalho com a versão ficaria velho depois dele.
        const linhas = texto.split('\n');
        const cabecalho = linhas.slice(0, linhas.findIndex((l) => !l.startsWith('#'))).map((l) => l.replace(/^# ?/, ''))
          .join(' ');
        assert.ok(linhas[0].startsWith(`# Esteira · ${fluxo}. `), linhas[0]);
        assert.doesNotMatch(cabecalho, /\{\{/);
        assert.match(cabecalho, /modelos\/chamadores\/ do núcleo diegors-prog\/esteira/);
        assert.match(cabecalho, /Não edite à mão além dos marcadores/);
        assert.match(cabecalho, /A versão em uso é a do uses: abaixo, que o Dependabot atualiza\./);
        // Nenhuma ferramenta que não existe (um comando de atualizar que regenera o arquivo).
        assert.doesNotMatch(cabecalho, /regenera|\/esteira:/);
      });

      it('topo sem permissões e um job só, esteira', () => {
        assert.match(texto, /^permissions: \{\}\s*$/m);
        assert.deepEqual([...lista.keys()], ['esteira']);
      });

      const job = lista.get('esteira');

      it('o freio é a primeira condição do if:, com o nome do FREIO do lib (na guarda, a única)', () => {
        const se = chaveDoJob(job, 'if').join('\n');
        if (fluxo === 'guarda') assert.equal(se.trimEnd(), `    if: >-\n      vars.${FREIO} != 'true'`);
        else assert.ok(se.startsWith(`    if: >-\n      vars.${FREIO} != 'true' && `), se.slice(0, 80));
      });

      it('o freio não vai por with: (o núcleo lê vars do repositório que chamou)', () => {
        assert.doesNotMatch((chaveDoJob(job, 'with') ?? []).join('\n'), new RegExp(`${FREIO}|vars\\.`, 'i'));
      });

      it('a fila do fluxo, sem cancelar e sem perder corrida; a guarda sem fila', () => {
        assert.ok(fluxo in FILAS, fluxo);
        if (FILAS[fluxo] === null) {
          assert.equal(chaveDoJob(job, 'concurrency'), null);
          return;
        }
        const fila = paresDoBloco(chaveDoJob(job, 'concurrency'));
        assert.deepEqual(Object.fromEntries(fila), { group: FILAS[fluxo], 'cancel-in-progress': 'false', queue: 'max' });
      });

      it('o teto é exatamente o que o núcleo pede, sem id-token', () => {
        assert.deepEqual(permissoesDoJob(job), tetoDoNucleo(nome));
        assert.doesNotMatch(texto, /id-token/);
      });

      it('uses com o SHA e a versão do núcleo, e o contrato do chamador', () => {
        const uses = chaveDoJob(job, 'uses')[0].trim();
        assert.equal(uses, `uses: diegors-prog/esteira/.github/workflows/${nome}@{{SHA}} # {{VERSAO}}`);
        assert.equal(chaveDoJob(job, 'with')[0].trim(), `with: { chamador: '${CONTRATO}' }`);
      });

      it('os segredos por nome, os mesmos que o núcleo declara; nunca inherit', () => {
        assert.doesNotMatch(texto, /secrets:\s*inherit/);
        const passados = paresDoBloco(chaveDoJob(job, 'secrets'));
        assert.deepEqual([...passados.keys()].sort(), segredosDoNucleo(nome));
        assert.deepEqual([...passados.keys()].sort(), [...segredosDoFluxo(fluxo)].sort());
        for (const [s, valor] of passados) assert.equal(valor, `\${{ secrets.${s} }}`, s);
      });

      it('só os marcadores {{SHA}} e {{VERSAO}} ({{BASE}} na guarda, {{CI}} no corrigir-ci); preenchidos, o uses passa no esteira-pin', () => {
        const marcadores = [...new Set(texto.match(/\{\{[A-Z]+\}\}/g))].sort();
        assert.deepEqual(marcadores, marcadoresDo(fluxo));
        const pronto = texto.replaceAll('{{SHA}}', '0123456789abcdef0123456789abcdef01234567').replaceAll('{{VERSAO}}', 'v0.1.0')
          .replaceAll('{{BASE}}', 'main').replaceAll('{{CI}}', 'CI');
        assert.doesNotMatch(pronto, /\{\{[A-Z]+\}\}/);
        const l = pronto.split('\n').find((x) => /^\s/.test(x) && x.trimStart().startsWith('uses: diegors-prog/esteira/'));
        assert.match(l, /@([0-9a-f]{40}) # (v[0-9]+\.[0-9]+\.[0-9]+)$/);
      });
    });
  }
});

describe('chamador da triagem: o filtro barato', () => {
  const se = chaveDoJob(jobs(ler('modelos/chamadores/esteira-triagem.yml')).get('esteira'), 'if').join(' ');

  it('a ideia só pelo label esteira:ideia, de pessoa de confiança ou do dono, nunca de bot', () => {
    assert.match(se, /github\.event\.label\.name == 'esteira:ideia'/);
    assert.match(se, /github\.event\.sender\.type != 'Bot'/);
    assert.match(se, /contains\(fromJSON\('\["OWNER","MEMBER","COLLABORATOR"\]'\), github\.event\.issue\.author_association\)/);
    assert.match(se, /github\.event\.sender\.login == github\.repository_owner/);
  });

  it('comentário: só em issue, de pessoa de confiança, sem marcador da esteira, nos estados que esperam resposta', () => {
    assert.match(se, /!github\.event\.issue\.pull_request/);
    assert.match(se, /github\.event\.comment\.user\.type != 'Bot'/);
    assert.match(se, /!contains\(github\.event\.comment\.body, '<!-- esteira:bot'\)/);
    assert.match(se, /contains\(fromJSON\('\["OWNER","MEMBER","COLLABORATOR"\]'\), github\.event\.comment\.author_association\)/);
    for (const estado of ['perguntas', 'proposta', 'pausada']) {
      assert.ok(se.includes(`contains(github.event.issue.labels.*.name, 'esteira:${estado}')`), estado);
    }
  });

  it('o disparo manual passa (o decidir confere a pessoa)', () => {
    assert.match(se, /github\.event_name == 'workflow_dispatch'/);
  });
});

describe('chamador do implementar: o filtro barato', () => {
  const texto = ler('modelos/chamadores/esteira-implementar.yml');
  const se = chaveDoJob(jobs(texto).get('esteira'), 'if').join(' ');

  it('acorda no comentário, na issue fechada (o desbloquear) e no disparo manual (o do desbloquear também)', () => {
    const on = texto.slice(texto.indexOf('\non:\n'), texto.indexOf('\npermissions:'));
    assert.match(on, /\n {2}issue_comment:\n {4}types: \[created\]\n/);
    assert.match(on, /\n {2}issues:\n {4}types: \[closed\]\n/);
    assert.match(on, /\n {2}workflow_dispatch:\n/);
    assert.deepEqual([...on.matchAll(/^ {2}([a-z_]+):$/gm)].map((m) => m[1]), ['issue_comment', 'issues', 'workflow_dispatch']);
  });

  it('o filtro vale só para o comentário: issue fechada e disparo manual passam (o desbloquear e o decidir conferem)', () => {
    assert.match(se, /\(github\.event_name != 'issue_comment' \|\| \(/);
  });

  it('comentário: só em issue, de pessoa de confiança, sem marcador da esteira, na proposta ou na pausa', () => {
    assert.match(se, /!github\.event\.issue\.pull_request/);
    assert.match(se, /github\.event\.comment\.user\.type != 'Bot'/);
    assert.match(se, /!contains\(github\.event\.comment\.body, '<!-- esteira:bot'\)/);
    assert.match(se, /contains\(fromJSON\('\["OWNER","MEMBER","COLLABORATOR"\]'\), github\.event\.comment\.author_association\)/);
    for (const estado of ['proposta', 'pausada']) {
      assert.ok(se.includes(`contains(github.event.issue.labels.*.name, 'esteira:${estado}')`), estado);
    }
    assert.ok(!se.includes("'esteira:perguntas'"), 'perguntas é da triagem');
  });
});

describe('chamador do ajustar: o filtro barato', () => {
  const texto = ler('modelos/chamadores/esteira-ajustar.yml');
  const se = chaveDoJob(jobs(texto).get('esteira'), 'if').join(' ');

  it('acorda só num comentário novo', () => {
    const on = texto.slice(texto.indexOf('\non:\n'), texto.indexOf('\npermissions:'));
    assert.equal(on, '\non:\n  issue_comment:\n    types: [created]');
  });

  it('num PR ou numa issue em esteira:pr-aberto, de pessoa de confiança, sem marcador e com @claude (o decidir confere tudo)', () => {
    // O contains do GitHub não diferencia maiúsculas: @Claude e @CLAUDE passam (a regra exata é a do portão). O label é
    // o do evento: o portão relê a issue na API.
    assert.equal(se.replace(/\s+/g, ' ').trim(), "if: >- vars.ESTEIRA_DESLIGADA != 'true' && (github.event.issue.pull_request || "
      + "contains(github.event.issue.labels.*.name, 'esteira:pr-aberto')) && "
      + "github.event.comment.user.type != 'Bot' && !contains(github.event.comment.body, '<!-- esteira:bot') && "
      + `contains(fromJSON('["OWNER","MEMBER","COLLABORATOR"]'), github.event.comment.author_association) && `
      + "contains(github.event.comment.body, '@claude')");
  });
});

describe('chamador da guarda', () => {
  it('só o push na base (o instalador preenche {{BASE}} com o branches.base do config)', () => {
    const texto = ler('modelos/chamadores/esteira-guarda.yml');
    const on = texto.slice(texto.indexOf('\non:\n'), texto.indexOf('\npermissions:'));
    assert.equal(on, "\non:\n  push:\n    branches: ['{{BASE}}']");
  });
});

describe('chamador do corrigir-ci: o filtro barato', () => {
  const texto = ler('modelos/chamadores/esteira-corrigir-ci.yml');
  const se = chaveDoJob(jobs(texto).get('esteira'), 'if').join(' ');

  it('acorda só quando a CI do config termina ({{CI}}: o instalador põe o ci.workflow)', () => {
    const on = texto.slice(texto.indexOf('\non:\n'), texto.indexOf('\npermissions:'));
    assert.equal(on, "\non:\n  workflow_run:\n    workflows: ['{{CI}}']\n    types: [completed]");
  });

  it('só a falha de um push neste repositório numa branch da esteira (o decidir confere tudo de novo)', () => {
    assert.match(se, /github\.event\.workflow_run\.conclusion == 'failure'/);
    assert.match(se, /github\.event\.workflow_run\.event == 'push'/);
    assert.match(se, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
    assert.match(se, /startsWith\(github\.event\.workflow_run\.head_branch, 'esteira\/'\)/);
    assert.equal((se.match(/ && /g) ?? []).length, 4, 'o freio e as quatro condições, nada mais');
  });
});
