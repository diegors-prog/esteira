// Os modelos de chamador (modelos/chamadores/): o que vai no repositório alvo. Um job só, o freio primeiro, a fila,
// o teto igual ao que o núcleo pede, o uses com SHA e versão, o contrato e os segredos por nome.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CONTRATO } from '../autorizar.mjs';
import { FREIO } from '../lib.mjs';
import { RAIZ, chaveDoJob, existe, jobs, ler, paresDoBloco, permissoesDoJob } from './yaml-texto.mjs';
import { SEGREDOS } from './constantes.mjs';

const MODELOS = readdirSync(join(RAIZ, 'modelos/chamadores')).filter((n) => /^esteira-[a-z-]+\.yml$/.test(n)).sort();

const FILAS = Object.freeze({ triagem: 'esteira-conversa', implementar: 'esteira-obra', ajustar: 'esteira-obra', 'corrigir-ci': 'esteira-obra' });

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

      it('topo sem permissões e um job só, esteira', () => {
        assert.match(texto, /^permissions: \{\}\s*$/m);
        assert.deepEqual([...lista.keys()], ['esteira']);
      });

      const job = lista.get('esteira');

      it('o freio é a primeira condição do if:, com o nome do FREIO do lib', () => {
        const se = chaveDoJob(job, 'if').join('\n');
        assert.ok(se.startsWith(`    if: >-\n      vars.${FREIO} != 'true' && `), se.slice(0, 80));
      });

      it('o freio não vai por with: (o núcleo lê vars do repositório que chamou)', () => {
        assert.doesNotMatch((chaveDoJob(job, 'with') ?? []).join('\n'), new RegExp(`${FREIO}|vars\\.`, 'i'));
      });

      it('a fila do fluxo, sem cancelar e sem perder corrida', () => {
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
        assert.deepEqual([...passados.keys()].sort(), [...SEGREDOS].sort());
        for (const [s, valor] of passados) assert.equal(valor, `\${{ secrets.${s} }}`, s);
      });

      it('só os marcadores {{SHA}} e {{VERSAO}}; preenchidos, o uses passa no esteira-pin', () => {
        const marcadores = [...new Set(texto.match(/\{\{[A-Z]+\}\}/g))].sort();
        assert.deepEqual(marcadores, ['{{SHA}}', '{{VERSAO}}']);
        const pronto = texto.replaceAll('{{SHA}}', '0123456789abcdef0123456789abcdef01234567').replaceAll('{{VERSAO}}', 'v0.1.0');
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
