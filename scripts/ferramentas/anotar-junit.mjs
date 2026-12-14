// Transforma as falhas de um relatório JUnit do node:test em anotações do GitHub Actions (::error), que qualquer um
// lê na página do commit e pela API, sem login. O log do Actions só abre com login.
// Uso: node scripts/ferramentas/anotar-junit.mjs <relatorio.xml>
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const LIMITE_ANOTACOES = 10; // o GitHub mostra até 10 anotações de erro por passo
const LIMITE_TEXTO = 3000;

const ENTIDADES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** Desfaz as entidades XML (&lt; &#10; &#x41; ...). */
export function desescapar(texto) {
  return texto.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (inteiro, nome) => {
    if (nome[0] === '#') {
      const codigo = nome[1] === 'x' || nome[1] === 'X' ? Number.parseInt(nome.slice(2), 16) : Number(nome.slice(1));
      return Number.isFinite(codigo) ? String.fromCodePoint(codigo) : inteiro;
    }
    return ENTIDADES[nome] ?? inteiro;
  });
}

/** Escapa o texto de um comando de workflow (::error title=...::mensagem). */
export function escaparComando(texto, propriedade = false) {
  let s = String(texto).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  if (propriedade) s = s.replace(/:/g, '%3A').replace(/,/g, '%2C');
  return s;
}

/** Falhas do relatório: [{ nome, texto }], na ordem em que aparecem. */
export function falhas(xml) {
  const achadas = [];
  const casos = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  for (const [, atributos, corpo = ''] of xml.matchAll(casos)) {
    const falha = /<failure\b([^>]*?)(?:\/>|>([\s\S]*?)<\/failure>)/.exec(corpo);
    if (!falha) continue;
    const nome = /\bname="([^"]*)"/.exec(atributos)?.[1] ?? '(sem nome)';
    const mensagem = /\bmessage="([^"]*)"/.exec(falha[1])?.[1] ?? '';
    const detalhes = (falha[2] ?? '').replace(/^<!\[CDATA\[|\]\]>$/g, '');
    const texto = [desescapar(mensagem), desescapar(detalhes)].filter((t) => t.trim()).join('\n').trim();
    achadas.push({ nome: desescapar(nome), texto: texto.slice(0, LIMITE_TEXTO) });
  }
  return achadas;
}

function principal(caminho) {
  let xml;
  try {
    xml = readFileSync(caminho, 'utf8');
  } catch {
    console.log(`::error::sem relatório dos testes em ${escaparComando(caminho)} (o node --test nem rodou?)`);
    return;
  }
  const lista = falhas(xml);
  if (lista.length === 0) {
    console.log('::error::os testes falharam, mas o relatório não tem nenhuma falha (erro fora de um teste?)');
    return;
  }
  for (const { nome, texto } of lista.slice(0, LIMITE_ANOTACOES)) {
    console.log(`::error title=${escaparComando(nome, true)}::${escaparComando(texto || 'falhou')}`);
  }
  if (lista.length > LIMITE_ANOTACOES) {
    console.log(`::error::mais ${lista.length - LIMITE_ANOTACOES} falha(s) só no log`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) principal(process.argv[2] ?? '');
