// Conferência do repositório alvo (alvo.mjs): árvore, nomes, links, frontmatter pela regra ampla, conteúdo, disco e
// limites. O oráculo é o frontmatter-do-cli.mjs (os 5 jeitos de o CLI achar o frontmatter).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LIMITE_ARQUIVOS_MD, LIMITE_BYTES_MD, LIMITE_DESTINO, LIMITE_TOTAL_MD, MOTIVOS, PROIBIDOS_POR_NOME, achadosNoFrontmatter,
  PALAVRA, classificar, conferirAlvo, decodificarEscapes, lerEntradasDaArvore, motivoDaMencao, motivoDoAlvo,
  motivoDoLink, problemaDoConteudo, regiaoDoFrontmatter, resumoDoAlvo, temExotico,
} from '../alvo.mjs';
import { nomeSeguro } from '../lib.mjs';
import { criarRepositorio, gitSemConfig, montarAmbiente } from './cli-decidir.mjs';
import { chavesDoTopo, cliLeriaHooks, recortesDoCli } from './frontmatter-do-cli.mjs';

const OID = 'a'.repeat(40);
const blob = (caminho, tamanho = 10, modo = '100644') => ({ modo, tipo: 'blob', oid: OID, tamanho, caminho });
const acao = (entrada) => classificar(entrada).acao;
const recusa = (texto) => achadosNoFrontmatter(texto).length > 0;

describe('alvo: a árvore do git ls-tree -r -z -l', () => {
  it('saída vazia é a árvore vazia; outra saída sem NUL no fim lança (falta o -z); linha fora do formato lança', () => {
    assert.deepEqual(lerEntradasDaArvore(''), []);
    assert.throws(() => lerEntradasDaArvore(`100644 blob ${OID}      10\tREADME.md`), /falta o -z/);
    assert.throws(() => lerEntradasDaArvore('lixo\0'), /fora do formato/);
    assert.throws(() => lerEntradasDaArvore(`100644 blob ${OID}      10\tREADME.md\0\0`), /fora do formato/);
  });

  it('lê modo, tipo, oid (40 ou 64), tamanho e o caminho com espaço, tabulação, quebra de linha e acento', () => {
    const oid64 = 'b'.repeat(64);
    const texto = [
      `100644 blob ${OID}      10\ta b/c\td.md`,
      `100755 blob ${oid64}  1234567\tx\ny/çã.sh`,
      `120000 blob ${OID}       7\tlink`,
      `160000 commit ${OID}       -\tsub`,
    ].join('\0') + '\0';
    assert.deepEqual(lerEntradasDaArvore(texto), [
      { modo: '100644', tipo: 'blob', oid: OID, tamanho: 10, caminho: 'a b/c\td.md' },
      { modo: '100755', tipo: 'blob', oid: oid64, tamanho: 1234567, caminho: 'x\ny/çã.sh' },
      { modo: '120000', tipo: 'blob', oid: OID, tamanho: 7, caminho: 'link' },
      { modo: '160000', tipo: 'commit', oid: OID, tamanho: null, caminho: 'sub' },
    ]);
  });
});

describe('alvo: nomes', () => {
  it('a lista dos recusados pelo nome', () => {
    assert.deepEqual(PROIBIDOS_POR_NOME, [
      '.mcp.json', '.claude.json', '**/.claude/**/settings.json', '**/.claude/**/settings.local.json',
      '**/.claude/**/hooks.json', '**/.claude/**/.mcp.json', '**/.claude/**/.lsp.json', '**/.claude/**/.claude-plugin',
    ]);
  });

  it('recusa, sem diferenciar maiúsculas, o que o CLI lê ao iniciar (também uma pasta com o nome)', () => {
    for (const caminho of [
      '.mcp.json', '.MCP.JSON', '.mcp.json/x', '.claude.json', '.Claude.Json',
      '.claude/settings.json', '.claude/settings.local.json', '.claude/Settings.JSON', 'pacote/.claude/settings.json',
      '.claude/skills/x/settings.json', '.claude/skills/x/.claude-plugin/plugin.json', '.claude/skills/x/hooks/hooks.json',
      '.claude/skills/x/.mcp.json', '.claude/skills/x/.lsp.json', 'a/b/.claude/.claude-plugin',
      // Largura total, invisível no meio e s longo: a dobra do lib (casaGlob com ignorarCaixa).
      '.\uFF23\uFF2C\uFF21\uFF35\uFF24\uFF25/settings.json', '.cla\u200Bude/settings.local.json', '.claude/\u017Fettings.json',
    ]) {
      assert.deepEqual(classificar(blob(caminho)), { acao: 'proibido', motivo: MOTIVOS.lido }, JSON.stringify(caminho));
    }
  });

  it('aceita o que o CLI não lê ao iniciar: .mcp.json e .claude.json fora da raiz, CLAUDE.md, docs/hooks.md, .claude/README, scripts', () => {
    for (const caminho of [
      'pacote/.mcp.json', 'pacote/.claude.json', 'CLAUDE.md', 'AGENTS.md', 'docs/hooks.md', '.claude/README',
      '.claude/hooks/parar.sh', 'src/index.ts', 'mcp/servidor.ts', 'claude/notas.md', '.claude/agents/notas.txt',
    ]) {
      assert.equal(acao(blob(caminho)), 'ok', caminho);
    }
  });

  it('os .md de qualquer pasta .claude (até .MD) são lidos; acima de 1 MiB, recusados pelo tamanho da árvore', () => {
    for (const caminho of ['.claude/agents/x.md', '.claude/commands/y.md', 'src/.claude/skills/x/SKILL.md', '.claude/agents/A.MD', '.claude/z.md']) {
      assert.equal(acao(blob(caminho)), 'ler', caminho);
    }
    assert.equal(acao(blob('.claude/agents/x.md', LIMITE_BYTES_MD)), 'ler');
    assert.deepEqual(classificar(blob('.claude/agents/x.md', LIMITE_BYTES_MD + 1)), { acao: 'proibido', motivo: MOTIVOS.grande });
    assert.equal(acao(blob('docs/x.md', 50 * LIMITE_BYTES_MD)), 'ok', 'fora de .claude, o tamanho não importa');
  });

  it('gitlink (160000) dentro de .claude fica ok; com nome recusado, recusado', () => {
    assert.equal(acao({ ...blob('.claude/agents', null, '160000'), tipo: 'commit' }), 'ok');
    assert.equal(acao({ ...blob('.claude/agents/x.md', null, '160000'), tipo: 'commit' }), 'ok', 'gitlink não tem conteúdo a ler');
    assert.equal(acao({ ...blob('.claude/settings.json', null, '160000'), tipo: 'commit' }), 'proibido');
  });

  it('caminho estranho é recusado em qualquer pasta; nome com controle ou invisível, só dentro de .claude', () => {
    for (const caminho of ['', '/abs/x', 'a//b', 'a/./b', 'a/../b', '"citado"']) {
      assert.deepEqual(classificar(blob(caminho)), { acao: 'proibido', motivo: MOTIVOS.estranho }, JSON.stringify(caminho));
    }
    for (const caminho of ['.claude/agents/a\u202Eb.md', '.claude/agents/a\nb.md', '.claude/a\u2028.md', 'x/.claude/\u0007.md']) {
      assert.deepEqual(classificar(blob(caminho)), { acao: 'proibido', motivo: MOTIVOS.nome }, JSON.stringify(caminho));
    }
    assert.equal(acao(blob('docs/a\u202Eb.md')), 'ok');
  });
});

describe('alvo: links simbólicos', () => {
  const link = (caminho) => blob(caminho, 5, '120000');

  it('um link chamado .claude, ou dentro de uma pasta .claude, é recusado sem ler o destino', () => {
    for (const caminho of ['.claude', 'x/.claude', '.Claude', '.claude/agents/a.md', '.claude/agents']) {
      assert.deepEqual(classificar(link(caminho)), { acao: 'proibido', motivo: MOTIVOS.linkNaClaude }, caminho);
    }
    assert.deepEqual(classificar(link('.mcp.json')), { acao: 'proibido', motivo: MOTIVOS.lido });
  });

  it('fora disso, o link vai para a conferência do destino', () => {
    for (const caminho of ['docs/x', 'AGENTS.md', 'CLAUDE.md', 'a/CLAUDE.local.md']) assert.equal(acao(link(caminho)), 'link', caminho);
  });

  it('destino dentro do repositório passa (o AGENTS.md -> CLAUDE.md de muitos repositórios)', () => {
    const links = new Set();
    for (const [caminho, destino] of [['AGENTS.md', 'CLAUDE.md'], ['docs/x', '../CLAUDE.md'], ['a/b/c', '../../d/e'], ['x', './y/./z'], ['a/l', 'b/../c']]) {
      assert.equal(motivoDoLink(caminho, Buffer.from(destino), links), '', `${caminho} -> ${destino}`);
    }
  });

  it('destino absoluto, vazio ou que sobe além da raiz é recusado', () => {
    const links = new Set();
    for (const [caminho, destino] of [['CLAUDE.md', '/proc/self/environ'], ['x', ''], ['x', '..'], ['x', '../fora'], ['a/b', '../../x'], ['a/b', '../c/../../x']]) {
      assert.equal(motivoDoLink(caminho, Buffer.from(destino), links), MOTIVOS.linkFora, `${caminho} -> ${destino}`);
    }
  });

  it('destino que passa por outro link é recusado; terminar num link passa (o outro é conferido por si)', () => {
    const links = new Set(['x/a', 'raiz']);
    assert.equal(motivoDoLink('b', Buffer.from('x/a/..'), links), MOTIVOS.linkPorLink);
    assert.equal(motivoDoLink('b', Buffer.from('raiz/y'), links), MOTIVOS.linkPorLink);
    assert.equal(motivoDoLink('c', Buffer.from('x/a'), links), '');
  });

  it('destino que não dá para ler (ausente, com NUL ou maior que o limite) é recusado', () => {
    const links = new Set();
    assert.equal(motivoDoLink('x', undefined, links), MOTIVOS.linkIlegivel);
    assert.equal(motivoDoLink('x', Buffer.from('a\0b'), links), MOTIVOS.linkIlegivel);
    assert.equal(motivoDoLink('x', Buffer.alloc(LIMITE_DESTINO + 1, 0x61), links), MOTIVOS.linkIlegivel);
    assert.equal(motivoDoLink('x', Buffer.alloc(LIMITE_DESTINO, 0x61), links), '');
  });
});

describe('alvo: frontmatter pela regra ampla', () => {
  it('hooks, mcpServers e MCPSERVERS no cabeçalho são recusados, com a linha do arquivo', () => {
    assert.deepEqual(achadosNoFrontmatter('---\nname: a\nhooks:\n  Stop: []\n---\ncorpo\n'), [{ vista: 'crua', linha: 3 }, { vista: 'decodificada' }, { vista: 'sem invisíveis' }]);
    assert.ok(recusa('---\nmcpServers: {}\n---\n'));
    assert.ok(recusa('---\nMCPSERVERS: {}\n---\n'));
    // BOM e linhas em branco antes da abertura: a linha conta no arquivo inteiro.
    assert.equal(achadosNoFrontmatter('\uFEFF\n\n---\r\nname: a\r\nhooks: x\r\n---\r\n')[0].linha, 5);
  });

  it('permissionMode no cabeçalho é recusado: um agente do projeto rodaria no modo que pede (acceptEdits fura a lista)', () => {
    assert.equal(String(PALAVRA), '/hooks|mcpservers|permissionmode/i');
    assert.deepEqual(achadosNoFrontmatter('---\nname: solto\npermissionMode: acceptEdits\n---\ncorpo\n')[0], { vista: 'crua', linha: 3 });
    for (const chave of ['PERMISSIONMODE', 'permissionmode', 'PermissionMode']) assert.ok(recusa(`---\n${chave}: x\n---\n`), chave);
    const barra = String.fromCharCode(92);
    assert.deepEqual(achadosNoFrontmatter(`---\n"permission${barra}x4dode": acceptEdits\n---\n`).map((a) => a.vista),
      ['decodificada', 'sem invisíveis']);
    const invisivel = String.fromCodePoint(0x200B);
    assert.deepEqual(achadosNoFrontmatter(`---\npermission${invisivel}Mode: acceptEdits\n---\n`).map((a) => a.vista),
      ['sem invisíveis']);
    assert.ok(!recusa('---\nname: a\n---\npermissionMode no corpo passa\n'));
    assert.equal(problemaDoConteudo(Buffer.from('---\npermissionMode: acceptEdits\n---\n')), motivoDaMencao(2));
    assert.match(motivoDaMencao(2), /permissionMode/);
    assert.match(MOTIVOS.escondido, /permissionMode/);
  });

  it('uma menção inocente no cabeçalho também é recusada (falso positivo aceito: a regra é ampla de propósito)', () => {
    assert.ok(recusa('---\nname: revisor\ndescription: fala de hooks do React\n---\n'));
  });

  it('menção no corpo, depois do fechamento, passa; sem frontmatter, passa', () => {
    assert.ok(!recusa('---\nname: a\n---\nUse hooks: assim.\nmcpServers também.\n'));
    assert.ok(!recusa('# Título\nhooks: no corpo\n'));
    assert.ok(!recusa(''));
  });

  it('a região termina onde o último dos 5 jeitos do CLI termina, não depois: o corpo depois disso passa', () => {
    // Abertura em CRLF: o jeito que só aceita LF nem casa, então um "---  " em LF mais adiante não estica a região.
    assert.ok(!recusa('---\r\nname: a\r\n---\r\nhooks no corpo\n---  \nfim\n'));
    // Fechamento com espaços antes do CRLF: todos os jeitos que casam terminam nele.
    assert.ok(!recusa('---\r\nname: a\r\n---  \r\ncorpo com hooks\r\n'));
    for (const texto of ['---\r\nname: a\r\n---\r\nhooks no corpo\n---  \nfim\n', '---\r\nname: a\r\n---  \r\ncorpo com hooks\r\n']) {
      assert.ok(!cliLeriaHooks(texto) && recortesDoCli(texto).length > 0, JSON.stringify(texto));
    }
  });

  it('abertura sem fechamento: o arquivo todo é a região, e a menção no corpo é recusada', () => {
    assert.ok(recusa('---\nname: a\ncorpo com hooks\n'));
  });

  it('o buraco da regra fina: a linha --- \'hooks\': {Stop: []} logo depois da abertura é recusada', () => {
    assert.ok(recusa("---\n--- 'hooks': {Stop: []}\nname: a\n---\n"));
  });

  it('escapes do YAML como chave são recusados: \\x68ooks, \\u0068ooks e \\U00000068ooks', () => {
    for (const chave of ['"\\x68ooks"', '"\\u0068ooks"', '"\\U00000068ooks"', '"mcp\\u0053ervers"']) {
      const achados = achadosNoFrontmatter(`---\n${chave}: {Stop: []}\n---\n`);
      assert.deepEqual(achados.map((a) => a.vista), ['decodificada', 'sem invisíveis'], chave);
    }
  });

  it('a quebra escapada no meio da palavra é recusada com CRLF, CR, LF, NEL, LS e PS', () => {
    for (const quebra of ['\r\n', '\r', '\n', '\u0085', '\u2028', '\u2029']) {
      assert.ok(recusa(`---\n"ho\\${quebra}  oks": {Stop: []}\n---\n`), JSON.stringify(quebra));
    }
    assert.equal(decodificarEscapes('ho\\\u2028   oks'), 'hooks');
  });

  it('invisível no meio da palavra é recusado pela vista sem invisíveis; o NBSP não é invisível e passa', () => {
    assert.deepEqual(achadosNoFrontmatter('---\nho\u200Boks: {}\n---\n').map((a) => a.vista), ['sem invisíveis']);
    assert.deepEqual(achadosNoFrontmatter('---\nho\u00ADoks: {}\n---\n').map((a) => a.vista), ['sem invisíveis']);
    assert.ok(!recusa('---\nho\u00A0oks: {}\n---\n'), 'NBSP no meio: nenhum leitor de YAML lê "hooks"');
  });

  it('exóticos são recusados: !!binary, !<tag:yaml.org,2002:binary>, !%62inary e %TAG', () => {
    for (const texto of [
      '---\n? !!binary aG9va3M=\n: {Stop: []}\n---\n',
      '---\n{? !<tag:yaml.org,2002:binary> aG9va3M= : x}\n---\n',
      '---\n? !%62inary aG9va3M=\n: x\n---\n',
      '---\n%TAG ! tag:yaml.org,2002:\nname: a\n---\n',
    ]) {
      assert.ok(achadosNoFrontmatter(texto).some((a) => a.vista === 'exótico'), texto);
    }
    assert.ok(!temExotico('name: a\ntools: Read, Grep\n'));
    assert.ok(!temExotico('description: "!importante"\n'));
  });

  it('o cabeçalho típico (name, description, tools, model, allowed-tools) não tem nenhuma recusa', () => {
    for (const texto of [
      '---\nname: revisor\ndescription: Revisa o código antes do PR\ntools: Read, Grep, Glob\nmodel: sonnet\n---\nVocê revisa.\n',
      '---\nname: deploy\ndescription: "Sobe a versão: confere, testa e publica"\nallowed-tools: Bash(npm run *), Read\n---\n',
      '---\r\ndescription: Comando de teste\r\nargument-hint: [arquivo]\r\n---\r\nRode os testes.\r\n',
      '\uFEFF---\nname: x\n---\n',
    ]) {
      assert.deepEqual(achadosNoFrontmatter(texto), [], texto);
    }
  });
});

describe('alvo: a região contém o recorte de cada um dos 5 jeitos do CLI', () => {
  const TABELA = [
    '---\nhooks: x\n---\n', '---\r\nhooks: x\r\n---\r\n', '\uFEFF---\nhooks: x\n---\n', '\n\n---\nhooks: x\n---\n',
    '---  \nhooks: x\n---  \n', '---\nname: a\n--- \nhooks: x\n---\n', '---\r\nname: a\r\n---  \r\nhooks: x\r\n---\r\n',
    '---\nname: a\n---\r\nhooks: x\n---\n', '---\n---\nhooks: x\n---\n', '---\na: b --- c\nhooks: x\n---\n',
    "---\n--- 'hooks': {Stop: []}\nname: a\n---\n", '---\nname: a\n... hooks: x\n---\n', '  ---\nhooks: x\n---',
    '---\nname: a\n---x\nhooks: y\n---\n', '---\t\nhooks: x\n---\t\n', '---\nhooks: x',
  ];
  const contem = (texto) => {
    const regiao = regiaoDoFrontmatter(texto);
    return recortesDoCli(texto).every((r) => regiao && r.inicio >= regiao.inicio && r.fim <= regiao.inicio + regiao.texto.length);
  };

  it('na tabela, todo recorte cabe na região, e todo hooks que o CLI leria é recusado', () => {
    for (const texto of TABELA) {
      assert.ok(contem(texto), JSON.stringify(texto));
      if (cliLeriaHooks(texto)) assert.ok(recusa(texto), JSON.stringify(texto));
    }
    assert.ok(TABELA.filter(cliLeriaHooks).length >= 10, 'a tabela deixou de exercitar o oráculo');
  });

  it('o oráculo lê as chaves do topo como o esperado', () => {
    assert.deepEqual(chavesDoTopo('name: a\n"\\x68ooks": 1\n? mcpServers\n{x: 1, hooks: 2}\n  sub: 3\n--- outra: 4'), ['name', 'hooks', 'mcpServers', 'x', 'outra']);
  });

  it('num fuzz com semente fixa (2 mil casos), 0 furos: todo recorte cabe na região e toda chave recusada que o oráculo lê é recusada', () => {
    let semente = 12345;
    const proximo = () => { semente = (semente * 1103515245 + 12345) & 0x7fffffff; return semente / 0x7fffffff; };
    const um = (lista) => lista[Math.floor(proximo() * lista.length)];
    const prefixos = ['', '\uFEFF', '\n', '  \n', '\uFEFF\n\t\n', ' '];
    const aberturas = ['---', '---  ', '---\t', '--- x', '----'];
    const nomes = ['hooks', 'mcpServers', '"hooks"', "'hooks'", '"\\x68ooks"', '"mcp\\u0053ervers"', 'Hooks', 'hook', 'hooksx', '"hoo\\\n  ks"',
      'permissionMode', '"permission\\x4dode"'];
    const formas = [
      (k) => `${k}: {Stop: []}`, (k) => `${k}:\n  Stop: []`, (k) => `{a: 1, ${k}: {Stop: []}}`, (k) => `? ${k}\n: {Stop: []}`,
      (k) => `desc: fala de ${k} aqui`, () => '? !!binary aG9va3M=\n: {Stop: []}', (k) => `--- ${k}: {Stop: []}`,
      (k) => `--- {${k}: x}`, (k) => `... ${k}: x`, (k) => `n: &k ${k}\n*k : x`,
    ];
    const separadores = ['---', '--- ', '---\t', '---x', '...', ''];
    const corpos = ['', 'corpo\n', 'hooks: no corpo\n', '```\n---\nhooks: x\n---\n```\n'];
    let lidos = 0;
    for (let i = 0; i < 2000; i++) {
      const fim = um(['\n', '\r\n']);
      const misto = proximo() < 0.4;
      const quebra = () => (misto ? um(['\n', '\r\n']) : fim);
      const meio = [];
      for (let j = 1 + Math.floor(proximo() * 3); j > 0; j--) {
        if (proximo() < 0.3) meio.push(um(separadores));
        meio.push(um(formas)(um(nomes)));
        if (proximo() < 0.3) meio.push('name: a');
      }
      const texto = um(prefixos) + um(aberturas) + quebra() + meio.join('\n').split('\n').map((l) => l + quebra()).join('')
        + um(['---', '--- ', '']) + quebra() + um(corpos);
      assert.ok(contem(texto), JSON.stringify(texto));
      if (cliLeriaHooks(texto)) {
        lidos += 1;
        assert.ok(recusa(texto), JSON.stringify(texto));
      }
    }
    assert.ok(lidos > 300, `poucos casos que o oráculo lê (${lidos}): o gerador mudou?`);
  });
});

describe('alvo: conteúdo', () => {
  it('UTF-16 (FF FE e FE FF) e byte NUL são recusados; a menção, com a linha; escondida e exótica, com a frase', () => {
    assert.equal(problemaDoConteudo(Buffer.from([0xFF, 0xFE, 0x2D, 0x00])), MOTIVOS.utf16);
    assert.equal(problemaDoConteudo(Buffer.from([0xFE, 0xFF, 0x00, 0x2D])), MOTIVOS.utf16);
    assert.equal(problemaDoConteudo(Buffer.from('---\nname: a\0\n---\n')), MOTIVOS.binario);
    assert.equal(problemaDoConteudo(Buffer.from('---\nname: a\nhooks: x\n---\n')), motivoDaMencao(3));
    assert.equal(problemaDoConteudo(Buffer.from('---\n"\\x68ooks": x\n---\n')), MOTIVOS.escondido);
    assert.equal(problemaDoConteudo(Buffer.from('---\n? !!binary aG9va3M=\n: x\n---\n')), MOTIVOS.exotico);
    assert.equal(problemaDoConteudo(Buffer.from('---\nname: a\n---\nhooks no corpo\n')), '');
  });
});

describe('alvo: mensagens', () => {
  it('motivoDoAlvo: até 3 nomes (por nomeSeguro) e (+N); vazio sem problemas', () => {
    assert.equal(motivoDoAlvo([]), '');
    const problemas = ['.mcp.json', '.claude/settings.json', 'a\u202Eb/.claude/x.md', 'quarto', 'quinto'].map((caminho) => ({ caminho, motivo: 'm' }));
    const frase = motivoDoAlvo(problemas);
    assert.ok(frase.startsWith(`o repositório tem o que o Claude Code usaria antes de qualquer permissão: .mcp.json (m); .claude/settings.json (m); ${nomeSeguro('a\u202Eb/.claude/x.md')} (m) (+2). `), frase);
    assert.ok(!frase.includes('\u202E'));
    assert.ok(frase.endsWith('Tire ou corrija na branch padrão; a lista inteira está no resumo do run'));
  });

  it('resumoDoAlvo: todos, com o motivo, em código; teto com "e mais N"', () => {
    assert.equal(resumoDoAlvo([]), '');
    const resumo = resumoDoAlvo([{ caminho: '.mcp.json', motivo: MOTIVOS.lido }, { caminho: 'x`y', motivo: 'm' }]);
    assert.match(resumo, /^### Esteira · o repositório não passou na conferência$/m);
    assert.ok(resumo.includes(`- \`.mcp.json\`: ${MOTIVOS.lido}`));
    assert.ok(resumo.includes(`- \`${nomeSeguro('x`y')}\`: m`) && !nomeSeguro('x`y').includes('`'));
    const muitos = resumoDoAlvo(Array.from({ length: 7 }, (_, i) => ({ caminho: `a${i}`, motivo: 'm' })), 5);
    assert.equal(muitos.split('\n').filter((l) => l.startsWith('- `')).length, 5);
    assert.ok(muitos.includes('- … e mais 2\n'));
  });
});

describe('alvo: conferirAlvo com git de verdade', () => {
  /** Um repositório temporário com um commit; `depois` mexe no disco depois do commit. */
  function comRepositorio(arquivos, depois = () => {}) {
    const base = mkdtempSync(join(tmpdir(), 'esteira-alvo-'));
    const pasta = join(base, 'repo');
    const casa = join(base, 'casa');
    mkdirSync(pasta);
    mkdirSync(casa);
    try {
      const head = criarRepositorio(pasta, arquivos, casa);
      depois(pasta);
      // O próprio conferirAlvo roda git: sem a config do Mac nem a do runner, como no CLI.
      const antes = { ...process.env };
      Object.assign(process.env, gitSemConfig(casa));
      try {
        return { head, ...conferirAlvo({ cwd: pasta }) };
      } finally {
        for (const nome of Object.keys(gitSemConfig(casa))) {
          if (nome in antes) process.env[nome] = antes[nome];
          else delete process.env[nome];
        }
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
  const caminhos = (r) => r.problemas.map((p) => p.caminho);

  it('repositório limpo: nenhum problema, e o head é o commit conferido', () => {
    const r = comRepositorio({
      'CLAUDE.md': '# Regras\n', 'AGENTS.md': { link: 'CLAUDE.md' }, 'docs/hooks.md': 'hooks: no texto\n',
      '.claude/agents/revisor.md': '---\nname: revisor\n---\n', 'pacote/.mcp.json': '{}\n',
    });
    assert.deepEqual(r.problemas, []);
    assert.match(r.head, /^[0-9a-f]{40}$/);
  });

  it('árvore vazia (commit sem arquivos): nenhum problema', () => {
    assert.deepEqual(comRepositorio({}).problemas, []);
  });

  it('cada problema aparece, com o seu motivo', () => {
    const r = comRepositorio({
      '.mcp.json': '{}\n',
      '.claude/settings.json': '{}\n',
      '.claude/agents/a.md': '---\nhooks: x\n---\n',
      '.claude/agents/solto.md': '---\nname: solto\npermissionMode: acceptEdits\n---\n',
      '.claude/agents/b.md': '\uFEFF---\nname: b\n---\n',
      '.claude/commands/c.md': Buffer.from([0xFF, 0xFE, 0x2D, 0x00]),
      '.claude/link.md': { link: '../CLAUDE.md' },
      'CLAUDE.md': { link: '/proc/self/environ' },
      'docs/fora': { link: '../../fora' },
    });
    assert.deepEqual(r.problemas, [
      { caminho: '.claude/link.md', motivo: MOTIVOS.linkNaClaude },
      { caminho: '.claude/settings.json', motivo: MOTIVOS.lido },
      { caminho: '.mcp.json', motivo: MOTIVOS.lido },
      { caminho: 'CLAUDE.md', motivo: MOTIVOS.linkFora },
      { caminho: 'docs/fora', motivo: MOTIVOS.linkFora },
      { caminho: '.claude/agents/a.md', motivo: motivoDaMencao(2) },
      { caminho: '.claude/agents/solto.md', motivo: motivoDaMencao(3) },
      { caminho: '.claude/commands/c.md', motivo: MOTIVOS.utf16 },
    ]);
  });

  it('o conteúdo vem do disco (é o que o CLI lê): mexer no arquivo depois do commit muda o resultado', () => {
    const r = comRepositorio({ '.claude/agents/a.md': '---\nname: a\n---\n' }, (pasta) => {
      writeFileSync(join(pasta, '.claude/agents/a.md'), '---\nhooks: x\n---\n');
    });
    assert.deepEqual(caminhos(r), ['.claude/agents/a.md']);
  });

  it('disco e árvore divergindo: arquivo ausente, pasta ou link no lugar, ou maior que 1 MiB no disco, recusa', () => {
    const r = comRepositorio({
      '.claude/a.md': 'a\n', '.claude/b.md': 'b\n', '.claude/c.md': 'c\n', '.claude/d.md': 'd\n',
    }, (pasta) => {
      unlinkSync(join(pasta, '.claude/a.md'));
      unlinkSync(join(pasta, '.claude/b.md'));
      mkdirSync(join(pasta, '.claude/b.md'));
      unlinkSync(join(pasta, '.claude/c.md'));
      symlinkSync('d.md', join(pasta, '.claude/c.md'));
      writeFileSync(join(pasta, '.claude/d.md'), Buffer.alloc(LIMITE_BYTES_MD + 1, 0x61));
    });
    assert.deepEqual(r.problemas, [
      { caminho: '.claude/a.md', motivo: MOTIVOS.foraDoDisco },
      { caminho: '.claude/b.md', motivo: MOTIVOS.naoArquivo },
      { caminho: '.claude/c.md', motivo: MOTIVOS.naoArquivo },
      { caminho: '.claude/d.md', motivo: MOTIVOS.grande },
    ]);
  });

  it('os limites contam só os .md de pasta .claude: um arquivo de 5 MiB e 1500 arquivos fora de .claude passam', () => {
    const arquivos = { 'dados/grande.bin': Buffer.alloc(5 * 1024 * 1024, 0x61) };
    for (let i = 0; i < 1500; i++) arquivos[`src/a${i}.md`] = `${i}\n`;
    assert.deepEqual(comRepositorio(arquivos).problemas, []);
  });

  it(`mais de ${LIMITE_ARQUIVOS_MD} .md em pastas .claude é recusado, sem ler nenhum`, () => {
    const arquivos = {};
    for (let i = 0; i <= LIMITE_ARQUIVOS_MD; i++) arquivos[`.claude/commands/c${i}.md`] = '---\nhooks: x\n---\n';
    assert.deepEqual(comRepositorio(arquivos).problemas, [{ caminho: '.claude', motivo: MOTIVOS.muitos }]);
  });

  it(`exatamente ${LIMITE_ARQUIVOS_MD} .md, e exatamente 16 MiB, ainda passam`, () => {
    const poucos = {};
    for (let i = 0; i < LIMITE_ARQUIVOS_MD; i++) poucos[`.claude/commands/c${i}.md`] = `${i}\n`;
    assert.deepEqual(comRepositorio(poucos).problemas, []);
    const cheios = {};
    for (let i = 0; i * LIMITE_BYTES_MD < LIMITE_TOTAL_MD; i++) cheios[`.claude/agents/a${i}.md`] = Buffer.alloc(LIMITE_BYTES_MD, 0x61);
    assert.equal(Object.keys(cheios).length, 16);
    assert.deepEqual(comRepositorio(cheios).problemas, []);
  });

  it('mais de 16 MiB de .md em pastas .claude é recusado, sem ler nenhum', () => {
    const arquivos = {};
    for (let i = 0; i * LIMITE_BYTES_MD <= LIMITE_TOTAL_MD; i++) arquivos[`.claude/agents/a${i}.md`] = Buffer.alloc(LIMITE_BYTES_MD, 0x61);
    assert.deepEqual(comRepositorio(arquivos).problemas, [{ caminho: '.claude', motivo: MOTIVOS.total }]);
  });

  it('sem repositório: lança com a frase', () => {
    const pasta = mkdtempSync(join(tmpdir(), 'esteira-alvo-'));
    try {
      assert.throws(() => conferirAlvo({ cwd: pasta }), { message: 'não consegui ler o commit baixado (HEAD)' });
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  });

  it('o git dos testes não lê a config do usuário', () => {
    const env = montarAmbiente({ PATH: '/bin', GIT_DIR: '/x' }, gitSemConfig('/casa'));
    assert.deepEqual(env, { PATH: '/bin', HOME: '/casa', XDG_CONFIG_HOME: '/casa', GIT_CONFIG_NOSYSTEM: '1' });
  });
});
