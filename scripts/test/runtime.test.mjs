// O plugin do CI (runtime/): versão igual à do núcleo, a skill de cada fluxo que o montar-args chama (com os
// argumentos que ele passa), os especialistas que o config pode ligar, só leitura, sem frontmatter perigoso, sem nada
// da demo, com a lista do que está fora do alcance igual à do lib, com a tabela da saída igual ao schema de cada
// fluxo, só com o git que as regras do montar-args liberam, as chaves do config e a marca de correção que o resto do
// núcleo conhece, o teto de turnos de cada obra e as regras que evitam parada à toa.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { TRAILER_CI } from '../autorizar.mjs';
import { PROTEGIDOS_EM_QUALQUER_PASTA, PROTEGIDOS_RAIZ } from '../lib.mjs';
import {
  CONTEXTO, FLUXOS, FLUXOS_OBRA, SCHEMAS, SKILL, TURNOS, gitFechado, montarArgs, negacoesDoGit,
} from '../montar-args.mjs';
import { ESPECIALISTAS } from '../schemas.mjs';
import { CONFIG } from './fixtures.mjs';
import { RAIZ, existe, ler } from './yaml-texto.mjs';

const BRANCH = 'esteira/7-mostrar-total';
const BASE = CONFIG.branches.base;
/** Os dados de cada fluxo, como o preparar-claude os passa para o montar-args. */
const DADOS = Object.freeze({
  triagem: { issue: 7, rodada: 1, max: 2 },
  implementar: { issue: 7, branch: BRANCH, base: BASE },
  ajustar: { onde: 'pr', pr: 12, issue: 7, branch: BRANCH, base: BASE },
  'corrigir-ci': { pr: 12, branch: BRANCH, base: BASE },
});

const lerSkill = (fluxo) => ler(`runtime/skills/${SKILL[fluxo]}/SKILL.md`);
const umaLinhaSo = (texto) => texto.replace(/\s+/g, ' ');

/** Frontmatter de um .md: Map chave → valor (só a primeira linha de cada chave). */
function frontmatter(texto) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(texto);
  assert.ok(m, 'sem frontmatter');
  const mapa = new Map();
  for (const l of m[1].split('\n')) {
    const c = /^([A-Za-z_-]+):\s*(.*)$/.exec(l);
    if (c) mapa.set(c[1], c[2]);
  }
  return mapa;
}

/** Arquivos de uma pasta e das subpastas, como caminhos relativos à raiz. */
function arquivosEm(pasta) {
  return readdirSync(join(RAIZ, pasta), { withFileTypes: true }).flatMap((item) => {
    const caminho = `${pasta}/${item.name}`;
    if (item.isDirectory()) return arquivosEm(caminho);
    return item.isFile() ? [caminho] : [];
  });
}

/** Os nomes dos argumentos de "a=1 b=2", na ordem. */
function nomesDosArgumentos(texto) {
  return [...texto.matchAll(/(?:^|\s)([a-z][a-z-]*)=/g)].map((m) => m[1]);
}

/** Os argumentos que o montar-args põe no prompt do fluxo (a 1ª linha, depois de "argumentos:"). */
function argumentosDoPrompt(fluxo) {
  const { prompt } = montarArgs({
    fluxo,
    config: CONFIG,
    nucleo: '/home/runner/work/_actions/diegors-prog/esteira/0123456789abcdef0123456789abcdef01234567',
    runnerTemp: '/home/runner/work/_temp',
    modelo: 'sonnet',
    dados: DADOS[fluxo],
  });
  const m = /argumentos: (.+)$/m.exec(prompt);
  assert.ok(m, prompt);
  return m[1];
}

/** O trecho de "## <título>" até o próximo "## ", ou null. */
function secao(texto, titulo) {
  const inicio = texto.indexOf(`\n## ${titulo}`);
  if (inicio === -1) return null;
  const fim = texto.indexOf('\n## ', inicio + 1);
  return texto.slice(inicio, fim === -1 ? undefined : fim);
}

/** As linhas da tabela da saída: { campo, quando, regra }. */
function linhasDaTabela(trecho) {
  return [...trecho.matchAll(/^\| `([a-z_]+)` \| ([^|]+) \| (.*) \|$/gm)]
    .map((m) => ({ campo: m[1], quando: m[2].trim(), regra: m[3] }));
}

/** A regra Bash(<padrão>) casa o comando? O "*" do padrão casa qualquer trecho, como nas regras do Claude Code. */
function casa(regra, comando) {
  const m = /^Bash\((.*)\)$/.exec(regra);
  assert.ok(m, regra);
  const fonte = m[1].split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${fonte}$`).test(comando);
}

/** Os limites (maxLength, maxItems) de um campo do schema, com os dos campos de dentro dele. */
function limites(propriedade) {
  const dentro = [
    ...Object.values(propriedade.properties ?? {}),
    ...(propriedade.items ? [propriedade.items, ...Object.values(propriedade.items.properties ?? {})] : []),
  ];
  return [propriedade, ...dentro].flatMap((p) => [p.maxLength, p.maxItems]).filter((n) => n !== undefined);
}

describe('runtime', () => {
  it('plugin esteira-ci com a versão do VERSAO, sem o "v"', () => {
    const plugin = JSON.parse(ler('runtime/.claude-plugin/plugin.json'));
    assert.equal(plugin.name, 'esteira-ci');
    assert.equal(`v${plugin.version}`, ler('VERSAO').trim());
    assert.deepEqual(Object.keys(plugin).sort(), ['description', 'name', 'version'], 'nada de hooks ou mcpServers no plugin');
  });

  it('o plugin não traz ganchos, servidores MCP nem configurações', () => {
    for (const proibido of ['hooks', '.mcp.json', 'settings.json', 'commands']) {
      assert.ok(!existe(`runtime/${proibido}`), proibido);
    }
  });

  it('uma skill por fluxo, com o nome que o montar-args chama, e nenhuma outra', () => {
    assert.deepEqual(Object.keys(SKILL), [...FLUXOS]);
    const pastas = readdirSync(join(RAIZ, 'runtime/skills'), { withFileTypes: true });
    assert.deepEqual(pastas.map((p) => p.name).sort(), Object.values(SKILL).sort());
    for (const fluxo of FLUXOS) {
      assert.deepEqual(readdirSync(join(RAIZ, 'runtime/skills', SKILL[fluxo])), ['SKILL.md'], fluxo);
      assert.equal(frontmatter(lerSkill(fluxo)).get('name'), SKILL[fluxo]);
    }
  });

  it('frontmatter das skills só com name, description e argument-hint (allowed-tools liberaria ferramenta na skill)', () => {
    for (const fluxo of FLUXOS) {
      assert.deepEqual([...frontmatter(lerSkill(fluxo)).keys()].sort(), ['argument-hint', 'description', 'name'], fluxo);
    }
  });

  it('o argument-hint de cada skill tem os argumentos do prompt do montar-args, na ordem, e cada um é explicado', () => {
    for (const fluxo of FLUXOS) {
      const skill = lerSkill(fluxo);
      const dica = frontmatter(skill).get('argument-hint').replace(/^"|"$/g, '');
      const doPrompt = nomesDosArgumentos(argumentosDoPrompt(fluxo));
      assert.ok(doPrompt.length >= 4, `${fluxo}: ${doPrompt}`);
      assert.deepEqual(nomesDosArgumentos(dica), doPrompt, fluxo);
      assert.ok(dica.includes(CONTEXTO[fluxo]), `${fluxo}: o argument-hint não cita ${CONTEXTO[fluxo]}`);
      assert.ok(skill.includes('Argumentos recebidos: $ARGUMENTS'), fluxo);
      for (const nome of doPrompt) assert.match(skill, new RegExp(`^- \`${nome}\`: `, 'm'), `${fluxo}: ${nome}`);
    }
  });

  it('os 5 especialistas: só leitura, herdam o modelo, leem o contrato copiado para .esteira/saida/', () => {
    const arquivos = readdirSync(join(RAIZ, 'runtime/agents')).filter((n) => n.endsWith('.md')).sort();
    assert.deepEqual(arquivos, [...ESPECIALISTAS].sort().map((e) => `${e}.md`));
    for (const e of ESPECIALISTAS) {
      const texto = ler(`runtime/agents/${e}.md`);
      const fm = frontmatter(texto);
      assert.equal(fm.get('name'), e);
      assert.equal(fm.get('tools'), 'Read, Glob, Grep', e);
      assert.equal(fm.get('model'), 'inherit', e);
      assert.deepEqual([...fm.keys()].sort(), ['description', 'model', 'name', 'tools'], `${e}: chave a mais no frontmatter`);
      assert.ok(texto.includes('`.esteira/saida/contrato-especialista.md`'), e);
    }
  });

  it('os especialistas do config de exemplo existem no plugin', () => {
    for (const e of CONFIG.especialistas) assert.ok(ESPECIALISTAS.includes(e), e);
  });

  it('quem chama especialista: a triagem, os 5; o implementar, o arquiteto e o de segurança (e só a descrição deles diz isso); ajustar e corrigir-ci, nenhum', () => {
    const triar = lerSkill('triagem');
    for (const e of ESPECIALISTAS) assert.ok(triar.includes(`\`esteira-ci:${e}\``), e);
    const implementar = lerSkill('implementar');
    for (const e of ['arquiteto', 'seguranca']) assert.ok(implementar.includes(`\`esteira-ci:${e}\``), e);
    for (const e of ESPECIALISTAS) {
      const descricao = frontmatter(ler(`runtime/agents/${e}.md`)).get('description');
      const chamado = implementar.includes(`\`esteira-ci:${e}\``);
      assert.equal(/implementador/.test(descricao), chamado, `${e}: a descrição diz que o implementador chama?`);
      if (chamado) assert.match(descricao, /implementador chama em obra M/, e);
    }
    for (const fluxo of ['ajustar', 'corrigir-ci']) {
      const skill = lerSkill(fluxo);
      assert.doesNotMatch(skill, /esteira-ci:/, fluxo);
      assert.ok(skill.includes('não chame especialistas'), fluxo);
    }
  });

  it('todo nome esteira-ci:<x> em runtime/ é uma skill ou um especialista do plugin', () => {
    const conhecidos = new Set([...Object.values(SKILL), ...ESPECIALISTAS]);
    for (const arquivo of arquivosEm('runtime')) {
      for (const m of ler(arquivo).matchAll(/esteira-ci:([A-Za-z0-9_-]+)/g)) {
        assert.ok(conhecidos.has(m[1]), `${arquivo}: esteira-ci:${m[1]}`);
      }
    }
  });

  it('"Fora do alcance" em cada skill: exatamente os protegidos fixos do lib (na raiz e em qualquer pasta)', () => {
    for (const fluxo of FLUXOS) {
      const linhas = lerSkill(fluxo).split('\n');
      const inicio = linhas.findIndex((l) => l.startsWith('- **Fora do alcance da esteira**'));
      assert.ok(inicio >= 0, `${fluxo}: sem o item "Fora do alcance da esteira"`);
      let fim = inicio + 1;
      while (fim < linhas.length && linhas[fim].startsWith('  ')) fim += 1;
      const item = linhas.slice(inicio, fim).map((l) => l.trim()).join(' ');
      const m = /na raiz, (.+?); em qualquer pasta, (.+?`)\. /.exec(item);
      assert.ok(m, `${fluxo}: ${item}`);
      const citados = (trecho) => [...trecho.matchAll(/`([^`]+)`/g)].map((c) => c[1]).sort();
      assert.deepEqual(citados(m[1]), [...PROTEGIDOS_RAIZ].sort(), fluxo);
      assert.deepEqual(citados(m[2]), [...PROTEGIDOS_EM_QUALQUER_PASTA].sort(), fluxo);
      if (FLUXOS_OBRA.includes(fluxo)) assert.ok(item.includes('`caminhos.protegidos`'), `${fluxo}: sem os protegidos do config`);
    }
  });

  it('a tabela da saída de cada fluxo com schema é o schema: campos, obrigatórios ("sempre"), valores e limites', () => {
    for (const [fluxo, schema] of Object.entries(SCHEMAS)) {
      const trecho = secao(lerSkill(fluxo), 'Saída estruturada');
      assert.ok(trecho, `${fluxo}: sem a seção "Saída estruturada"`);
      const linhas = linhasDaTabela(trecho);
      assert.deepEqual(linhas.map((l) => l.campo).sort(), Object.keys(schema.properties).sort(), fluxo);
      assert.deepEqual(linhas.filter((l) => l.quando === 'sempre').map((l) => l.campo).sort(), [...schema.required].sort(), fluxo);
      const inicioDoAviso = trecho.indexOf('\n`mensagem_aviso` é ');
      assert.ok(inicioDoAviso >= 0, `${fluxo}: sem o parágrafo da mensagem_aviso`);
      const fimDoAviso = trecho.indexOf('\n\n', inicioDoAviso + 1);
      const aviso = trecho.slice(inicioDoAviso, fimDoAviso === -1 ? undefined : fimDoAviso);
      for (const { campo, regra } of linhas) {
        const propriedade = schema.properties[campo];
        for (const valor of propriedade.enum ?? []) assert.ok(regra.includes(`\`${valor}\``), `${fluxo}.${campo}: ${valor}`);
        const onde = campo === 'mensagem_aviso' ? aviso : regra;
        for (const n of limites(propriedade)) assert.match(onde, new RegExp(`\\b${n}\\b`), `${fluxo}.${campo}: o limite ${n}`);
      }
    }
  });

  it('fluxo sem schema (corrigir-ci) não pede saída estruturada: o resultado é o commit', () => {
    for (const fluxo of FLUXOS.filter((f) => !SCHEMAS[f])) {
      const skill = lerSkill(fluxo);
      assert.equal(secao(skill, 'Saída estruturada'), null, fluxo);
      assert.doesNotMatch(skill, /mensagem_aviso|JSON/, fluxo);
    }
  });

  it('a mensagem_aviso pelo nome novo, sem repetir a 1ª linha do aviso, em toda skill com schema', () => {
    for (const fluxo of Object.keys(SCHEMAS)) {
      assert.ok(umaLinhaSo(lerSkill(fluxo)).includes('Não repita o repositório, o número'), fluxo);
    }
    // O nome antigo do campo, montado aqui para não ficar escrito, não aparece em nenhum arquivo de runtime/.
    const nomeVelho = ['mensagem', 'telegram'].join('_');
    const arquivos = arquivosEm('runtime');
    assert.ok(arquivos.includes('runtime/skills/triar/SKILL.md'), arquivos.join(', '));
    for (const arquivo of arquivos) assert.ok(!ler(arquivo).includes(nomeVelho), arquivo);
  });

  it('todo comando git que uma skill cita o git fechado das obras libera, e nenhuma negação do git pega', () => {
    let vistos = 0;
    for (const fluxo of FLUXOS) {
      for (const m of lerSkill(fluxo).matchAll(/`(git [^`]+)`/g)) {
        const comando = m[1].replaceAll('<base>', BASE);
        assert.ok(gitFechado(BASE).some((regra) => casa(regra, comando)), `${fluxo}: ${m[1]} não está liberado`);
        assert.ok(!negacoesDoGit().some((regra) => casa(regra, comando)), `${fluxo}: ${m[1]} é negado`);
        vistos += 1;
      }
    }
    assert.ok(vistos >= 8, `só ${vistos} comandos git citados`);
  });

  it('cada obra diz o seu teto de turnos (o --max-turns do montar-args) e onde parar antes dele', () => {
    for (const fluxo of FLUXOS_OBRA) {
      const texto = umaLinhaSo(lerSkill(fluxo));
      assert.ok(texto.includes(`no máximo ${TURNOS[fluxo]} turnos`), `${fluxo}: o teto de ${TURNOS[fluxo]} turnos`);
      assert.ok(texto.includes(`Perto de ${Math.round((TURNOS[fluxo] * 3) / 4)},`), `${fluxo}: três quartos do teto`);
    }
  });

  it('as obras trazem as regras que evitam parada à toa e vazamento', () => {
    const regras = [
      [/vale a negação/, 'a negação vale mais que o arquivo'],
      [/Apagar ou renomear arquivo e instalar dependência não estão ao seu alcance/, 'o que não dá para fazer'],
      [/Os comandos de verificação rodam exatamente como estão no arquivo/, 'o comando de verificação sem variação'],
      [/não diferencia maiúsculas de minúsculas/, 'os protegidos, sem diferença de caixa'],
      [/Commit só com arquivo que casa com `caminhos\.editaveis`/, 'só editável no commit'],
      [/não a monte com `\$\(…\)`, heredoc ou pipe/, 'a mensagem do commit só com -m'],
      [/Nada com formato de credencial/, 'nada com cara de segredo, nem de exemplo'],
      [/Tudo o que você escreve é público/, 'o texto é público'],
      [/Não marque ninguém com @/, 'sem menção'],
      [/O `CLAUDE\.md` da raiz, se existir, manda no estilo, na organização do código e nos testes/, 'o alcance do CLAUDE.md'],
    ];
    for (const fluxo of FLUXOS_OBRA) {
      const texto = umaLinhaSo(lerSkill(fluxo));
      for (const [regra, motivo] of regras) assert.match(texto, regra, `${fluxo}: ${motivo}`);
    }
  });

  it('nas obras, o commit vem depois do teste: o passo do git add diz "verde" antes dele', () => {
    for (const fluxo of FLUXOS_OBRA) {
      const passos = secao(lerSkill(fluxo), 'Passo a passo');
      assert.ok(passos, `${fluxo}: sem o passo a passo`);
      const doCommit = passos.split(/\n(?=\d+\. )/).filter((item) => item.includes('`git add <arquivos>`'));
      assert.equal(doCommit.length, 1, `${fluxo}: um passo só com o git add`);
      const item = umaLinhaSo(doCommit[0]);
      const verde = item.search(/\bverde\b/);
      assert.ok(verde >= 0 && verde < item.indexOf('`git add <arquivos>`'), `${fluxo}: ${item.slice(0, 160)}`);
    }
  });

  it('o implementar sabe quanto do resumo vira o motivo da pausa (o corte do abrir-pr)', () => {
    const m = /umaLinha\(saida\.resumo\), (\d+)\)/.exec(ler('scripts/abrir-pr.mjs'));
    assert.ok(m, 'o abrir-pr não corta mais o resumo do nao_consegui assim');
    const linha = linhasDaTabela(secao(lerSkill('implementar'), 'Saída estruturada')).find((l) => l.campo === 'resumo');
    assert.ok(linha, 'sem a linha do resumo');
    assert.match(linha.regra, new RegExp(`\\b${m[1]} caracteres\\b`), 'o corte do motivo');
  });

  it('as chaves do config que runtime/ cita existem no config; cada obra cita as que guiam o trabalho', () => {
    const valor = (caminho) => caminho.split('.').reduce((o, chave) => (o && Object.hasOwn(o, chave) ? o[chave] : undefined), CONFIG);
    const raizes = Object.keys(CONFIG).join('|');
    for (const arquivo of arquivosEm('runtime')) {
      for (const m of ler(arquivo).matchAll(new RegExp(`\`((?:${raizes})\\.[a-z_]+)\``, 'g'))) {
        assert.notEqual(valor(m[1]), undefined, `${arquivo}: ${m[1]}`);
      }
    }
    for (const fluxo of FLUXOS_OBRA) {
      const skill = lerSkill(fluxo);
      for (const chave of ['caminhos.editaveis', 'caminhos.protegidos', 'verificacao.comandos', 'verificacao.teste']) {
        assert.ok(skill.includes(`\`${chave}\``), `${fluxo}: ${chave}`);
      }
      assert.ok(skill.includes('`.esteira/config.json`'), fluxo);
    }
  });

  it('as obras: nenhuma palavra de fechamento nas mensagens de commit, e a marca do corrigir-ci é a do portão', () => {
    for (const fluxo of FLUXOS_OBRA) {
      assert.match(umaLinhaSo(lerSkill(fluxo)), /nunca escreva palavra de fechamento/i, fluxo);
    }
    const marca = /`(Esteira-Correcao: [a-z]+)`/.exec(lerSkill('corrigir-ci'));
    assert.ok(marca, 'o corrigir-ci não cita a marca da correção');
    assert.match(marca[1], TRAILER_CI);
  });

  it('o contrato existe e o preparar-claude o copia', () => {
    assert.ok(existe('runtime/contrato-especialista.md'));
    assert.match(ler('scripts/preparar-claude.mjs'), /join\(env\.NUCLEO, 'runtime', 'contrato-especialista\.md'\)/);
  });

  it('nada da demo em runtime/ (lista de tarefas, src/ fixo, npm, main fixa, prefixo feature/, Telegram)', () => {
    const arquivos = arquivosEm('runtime');
    assert.ok(arquivos.length >= 11, arquivos.join(', '));
    const demo = [
      /src\/tarefas/, /lista de tarefas/i, /repositorio\.js/, /\bnpm\b/, /package\.json/, /esteira-triar\b/,
      /esteira-implementar\b/, /\bmain\b/, /\bfeature\//, /telegram/i,
    ];
    for (const arquivo of arquivos) {
      const texto = ler(arquivo);
      for (const padrao of demo) assert.doesNotMatch(texto, padrao, `${arquivo}: ${padrao}`);
    }
  });
});
